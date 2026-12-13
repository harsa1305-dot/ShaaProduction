import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertLockedVoiceProfileDeleteAllowed,
  assertLockedVoiceProfileRowUpdateAllowed,
  VOICE_PROFILE_IMMUTABLE_COLUMNS,
} from "@/lib/voice";

const OWNER_UUID = "11111111-1111-4111-8111-111111111111";
const ATTACKER_UUID = "99999999-9999-4999-8999-999999999999";
const AUDITION_UUID = "22222222-2222-4222-8222-222222222222";
const OTHER_AUDITION_UUID = "44444444-4444-4444-8444-444444444444";
const MASCOT_CHAR_UUID = "33333333-3333-4333-8333-333333333333";

interface MockDbState {
  sessionUserId: string | null;
  users: Array<Record<string, unknown>>;
  auditions: Map<string, Record<string, unknown>>;
  playbackSessions: Map<string, Record<string, unknown>>;
  voiceProfiles: Array<Record<string, unknown>>;
  npcAssignments: Array<Record<string, unknown>>;
  characters: Array<Record<string, unknown>>;
  storageObjects: Map<string, Uint8Array>;
  authenticatedAccessDenials: Array<{ table: string; op: string }>;
  adminWrites: Array<{ table: string; op: string; payload?: unknown }>;
}

const state: MockDbState = {
  sessionUserId: OWNER_UUID,
  users: [],
  auditions: new Map(),
  playbackSessions: new Map(),
  voiceProfiles: [],
  npcAssignments: [],
  characters: [],
  storageObjects: new Map(),
  authenticatedAccessDenials: [],
  adminWrites: [],
};

type QueryResult = { data: unknown; error: { code?: string; message: string } | null };

function makeQueryBuilder(table: string, role: "authenticated" | "service_role") {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let orderField: string | null = null;
  let orderAsc = true;
  let limitCount: number | null = null;

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === "users") return state.users;
    if (table === "voice_auditions") return Array.from(state.auditions.values());
    if (table === "voice_audition_playback_sessions") {
      return Array.from(state.playbackSessions.values());
    }
    if (table === "voice_profiles") return state.voiceProfiles;
    if (table === "npc_voice_assignments") return state.npcAssignments;
    if (table === "characters") return state.characters;
    return [];
  };

  const executeSelect = () => {
    let rows = getRows().filter((r) => filters.every((fn) => fn(r)));
    if (orderField) {
      const f = orderField;
      rows = [...rows].sort((a, b) => {
        const av = a[f];
        const bv = b[f];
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

  let pendingOp: "select" | "insert" | "update" | "delete" = "select";
  let pendingPayload: Record<string, unknown> | null = null;

  const finalize = async (
    singleMode: "many" | "single" | "maybeSingle" = "many"
  ): Promise<QueryResult> => {
    // Server-only table: zero authenticated Data API access (not even SELECT)
    if (role === "authenticated" && table === "voice_audition_playback_sessions") {
      state.authenticatedAccessDenials.push({ table, op: pendingOp });
      return {
        data: null,
        error: {
          code: "42501",
          message: "permission denied for table voice_audition_playback_sessions",
        },
      };
    }

    // Read-only authenticated tables: zero direct INSERT/UPDATE/DELETE
    if (
      role === "authenticated" &&
      pendingOp !== "select" &&
      (table === "voice_auditions" ||
        table === "voice_profiles" ||
        table === "npc_voice_assignments")
    ) {
      state.authenticatedAccessDenials.push({ table, op: pendingOp });
      return {
        data: null,
        error: {
          code: "42501",
          message: `permission denied for table ${table}`,
        },
      };
    }

    if (pendingOp === "select") {
      const rows = executeSelect();
      if (singleMode === "single") {
        return rows[0]
          ? { data: rows[0], error: null }
          : { data: null, error: { message: "Row not found" } };
      }
      if (singleMode === "maybeSingle") {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
    }

    if (pendingOp === "insert" && pendingPayload) {
      state.adminWrites.push({ table, op: "insert", payload: { ...pendingPayload } });
      const newRow = { id: crypto.randomUUID(), ...pendingPayload };
      if (table === "voice_auditions") {
        state.auditions.set(String(newRow.id), newRow);
      } else if (table === "voice_audition_playback_sessions") {
        state.playbackSessions.set(String(newRow.id), newRow);
      } else if (table === "voice_profiles") {
        state.voiceProfiles.push(newRow);
      } else if (table === "npc_voice_assignments") {
        state.npcAssignments.push(newRow);
      }
      return { data: singleMode === "many" ? [newRow] : newRow, error: null };
    }

    if (pendingOp === "update" && pendingPayload) {
      const targets = executeSelect();
      for (const row of targets) {
        // Mirror PostgreSQL full-row protect_locked_voice_profiles() trigger
        if (table === "voice_profiles") {
          try {
            assertLockedVoiceProfileRowUpdateAllowed(row, { ...row, ...pendingPayload });
          } catch (err) {
            return {
              data: null,
              error: { message: err instanceof Error ? err.message : "Immutable row" },
            };
          }
        }
        // Mirror PostgreSQL protect_voice_auditions_integrity() trigger
        if (
          table === "voice_auditions" &&
          pendingPayload.user_id !== undefined &&
          pendingPayload.user_id !== row.user_id
        ) {
          return {
            data: null,
            error: { message: "Ownership Protection: user_id cannot be changed." },
          };
        }
        Object.assign(row, pendingPayload);
      }
      state.adminWrites.push({ table, op: "update", payload: { ...pendingPayload } });
      return { data: targets, error: null };
    }

    if (pendingOp === "delete") {
      const targets = executeSelect();
      if (table === "voice_profiles") {
        for (const row of targets) {
          try {
            assertLockedVoiceProfileDeleteAllowed(row);
          } catch (err) {
            return {
              data: null,
              error: { message: err instanceof Error ? err.message : "Cannot delete locked row" },
            };
          }
        }
        const ids = new Set(targets.map((r) => r.id));
        state.voiceProfiles = state.voiceProfiles.filter((r) => !ids.has(r.id));
      } else if (table === "npc_voice_assignments") {
        const ids = new Set(targets.map((r) => r.id));
        state.npcAssignments = state.npcAssignments.filter((r) => !ids.has(r.id));
      }
      state.adminWrites.push({ table, op: "delete" });
      return { data: targets, error: null };
    }

    return { data: null, error: null };
  };

  const builder = {
    select: (_cols?: string) => {
      void _cols;
      return builder;
    },
    insert: (payload: Record<string, unknown>) => {
      pendingOp = "insert";
      pendingPayload = payload;
      return builder;
    },
    update: (payload: Record<string, unknown>) => {
      pendingOp = "update";
      pendingPayload = payload;
      return builder;
    },
    delete: () => {
      pendingOp = "delete";
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return builder;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) =>
        val === null ? r[col] === null || r[col] === undefined : r[col] === val
      );
      return builder;
    },
    order: (col: string, opts?: { ascending?: boolean }) => {
      orderField = col;
      orderAsc = opts?.ascending !== false;
      return builder;
    },
    limit: (n: number) => {
      limitCount = n;
      return builder;
    },
    single: () => finalize("single"),
    maybeSingle: () => finalize("maybeSingle"),
    then: <TResult1 = QueryResult, TResult2 = never>(
      onFulfilled?: ((v: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
      onRejected?: ((e: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ) => finalize("many").then(onFulfilled, onRejected),
  };

  return builder;
}

function makeMockClient(role: "authenticated" | "service_role") {
  return {
    auth: {
      getUser: async () =>
        state.sessionUserId
          ? {
              data: { user: { id: state.sessionUserId, email: "owner@shaa.studio" } },
              error: null,
            }
          : { data: { user: null }, error: { message: "Not authenticated" } },
    },
    from: (table: string) => makeQueryBuilder(table, role),
    storage: {
      listBuckets: async () => ({
        data: [{ id: "audio", public: false }],
        error: null,
      }),
      from: (bucket: string) => ({
        upload: async (objectPath: string, bytes: Uint8Array) => {
          if (bucket !== "audio") return { error: { message: "Wrong bucket" } };
          state.storageObjects.set(objectPath, bytes);
          return { data: { path: objectPath }, error: null };
        },
        download: async (objectPath: string) => {
          const bytes = state.storageObjects.get(objectPath);
          if (!bytes) return { data: null, error: { message: "Object not found" } };
          return { data: new Blob([Buffer.from(bytes)]), error: null };
        },
        list: async (folder: string) => {
          const prefix = `${folder}/`;
          const items = Array.from(state.storageObjects.entries())
            .filter(([k]) => k.startsWith(prefix))
            .map(([k, v]) => ({
              name: k.slice(prefix.length),
              metadata: { size: v.byteLength },
            }));
          return { data: items, error: null };
        },
      }),
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => makeMockClient("authenticated")),
  createSupabaseAdminClient: vi.fn(() => makeMockClient("service_role")),
}));

vi.mock("@/lib/supabase/studio-service", () => ({
  checkSupabaseInfrastructure: vi.fn(async () => ({
    connected: true,
    schemaMigrated: true,
    storageReady: true,
    existingBuckets: ["mascots", "references", "clips", "audio", "subtitles", "exports"],
    missingBuckets: [],
    diagnosticMessage: null,
  })),
}));

import { POST as postAuditions } from "@/app/api/voice/auditions/route";
import { GET as getAuditionAudio } from "@/app/api/voice/auditions/[id]/audio/route";
import { PATCH as patchEvaluate } from "@/app/api/voice/auditions/[id]/evaluate/route";
import { POST as postCreatePlayback } from "@/app/api/voice/auditions/[id]/playback/route";
import { POST as postCompletePlayback } from "@/app/api/voice/auditions/[id]/playback/complete/route";
import { POST as postApproveBible } from "@/app/api/voice/bible/approve/route";
import { POST as postNpc } from "@/app/api/voice/npcs/route";

describe("Final Security Hardening — Full-Row Voice Version Protection & Server-Verified Playback Sessions", () => {
  beforeEach(() => {
    state.sessionUserId = OWNER_UUID;
    state.users = [
      {
        id: OWNER_UUID,
        email: "owner@shaa.studio",
        display_name: "SHAA Studio Owner",
        role: "owner",
        is_active: true,
      },
    ];
    state.auditions.clear();
    state.playbackSessions.clear();
    state.voiceProfiles = [];
    state.npcAssignments = [];
    state.characters = [
      {
        id: MASCOT_CHAR_UUID,
        user_id: OWNER_UUID,
        slug: "neoz",
        name: "Neoz",
        is_official_mascot: true,
      },
    ];
    state.storageObjects.clear();
    state.authenticatedAccessDenials = [];
    state.adminWrites = [];
  });

  it("denies direct authenticated Data API writes to voice tables AND all direct access to playback sessions", async () => {
    const authClient = makeMockClient("authenticated");

    const auditionUpdate = await authClient
      .from("voice_auditions")
      .update({ is_mock_preview: false, owner_decision: "approved" })
      .eq("id", AUDITION_UUID);
    expect(auditionUpdate.error?.code).toBe("42501");

    const profileUpdate = await authClient
      .from("voice_profiles")
      .update({ provider_voice_id: "Indonesian_BossyLeader", is_locked: false })
      .eq("character_id", MASCOT_CHAR_UUID);
    expect(profileUpdate.error?.code).toBe("42501");

    const npcInsert = await authClient.from("npc_voice_assignments").insert({
      user_id: OWNER_UUID,
      npc_name: "Bypassed NPC",
      voice_id: "Indonesian_ReservedYoungMan",
    });
    expect(npcInsert.error?.code).toBe("42501");

    const playbackSelect = await authClient
      .from("voice_audition_playback_sessions")
      .select("*")
      .eq("user_id", OWNER_UUID);
    expect(playbackSelect.error?.code).toBe("42501");

    expect(state.authenticatedAccessDenials).toHaveLength(4);
  });

  it("blocks in-place mutation of EVERY column (all 27) and deletion on locked/approved voice_profiles, allowing only technical updated_at", async () => {
    const adminClient = makeMockClient("service_role");
    const lockedV1: Record<string, unknown> = {
      id: "vp-v1-locked",
      user_id: OWNER_UUID,
      character_id: MASCOT_CHAR_UUID,
      version: 1,
      is_locked: true,
      provider: "kiosapi_id",
      provider_voice_id: "Indonesian_ReservedYoungMan",
      language: "id",
      pitch: "medium-low",
      timbre: "deep cool",
      resonance: "chest",
      articulation: "crisp",
      tempo: "measured",
      intonation: "calm",
      characteristics: "mysterious",
      laugh_style: "subtle",
      cry_style: "restrained",
      shout_style: "firm",
      whisper_style: "quiet",
      approved_at: "2026-12-06T00:00:00Z",
      created_at: "2026-12-06T00:00:00Z",
      updated_at: "2026-12-06T00:00:00Z",
      character_name: "Neoz",
      model_id: "minimax/speech-2.8-turbo",
      approved_status: "approved",
      personality_profile: { traitsId: ["Tenang"] },
      is_recurring_npc: false,
      series_id: null,
    };
    state.voiceProfiles.push({ ...lockedV1 });

    // Every single non-updated_at column update MUST fail even via service_role
    for (const col of VOICE_PROFILE_IMMUTABLE_COLUMNS) {
      const value =
        col === "is_locked"
          ? false
          : col === "is_recurring_npc"
            ? true
            : col === "version"
              ? 99
              : col === "personality_profile"
                ? { traitsId: ["Hacked"] }
                : `tampered-${col}`;
      const res = await adminClient
        .from("voice_profiles")
        .update({ [col]: value })
        .eq("id", "vp-v1-locked");
      expect(res.error, `Expected column '${col}' update to be rejected`).not.toBeNull();
    }

    // Deleting locked row MUST fail
    const delRes = await adminClient
      .from("voice_profiles")
      .delete()
      .eq("id", "vp-v1-locked");
    expect(delRes.error?.message).toMatch(/cannot be deleted/i);
    expect(state.voiceProfiles).toHaveLength(1);

    // Updating technical `updated_at` ONLY succeeds
    const touchRes = await adminClient
      .from("voice_profiles")
      .update({ updated_at: "2026-12-06T02:00:00Z" })
      .eq("id", "vp-v1-locked");
    expect(touchRes.error).toBeNull();
    expect(state.voiceProfiles[0]?.updated_at).toBe("2026-12-06T02:00:00Z");
    expect(state.voiceProfiles[0]?.provider_voice_id).toBe("Indonesian_ReservedYoungMan");
  });

  it("rejects client user_id tampering across all voice mutation routes and derives user_id strictly from session", async () => {
    const res1 = await postAuditions(
      new NextRequest("http://localhost/api/voice/auditions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: ATTACKER_UUID,
          characterSlug: "neoz",
          characterName: "Neoz",
          voiceId: "Indonesian_ReservedYoungMan",
          scriptText: "Selamat datang di SHAA Productions.",
          executionMode: "mock_preview",
        }),
      })
    );
    expect(res1.status).toBe(400);

    const res2 = await patchEvaluate(
      new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/evaluate`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: ATTACKER_UUID, scores: { clarity: 5 } }),
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(res2.status).toBe(400);

    const res3 = await postApproveBible(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: ATTACKER_UUID,
          targetMascot: "neoz",
          auditionId: AUDITION_UUID,
          candidateVoiceId: "Indonesian_ReservedYoungMan",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
        }),
      })
    );
    expect(res3.status).toBe(400);

    const res4 = await postNpc(
      new NextRequest("http://localhost/api/voice/npcs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: ATTACKER_UUID,
          npcName: "Sensei Kaito",
          voiceId: "Indonesian_CaringMan",
        }),
      })
    );
    expect(res4.status).toBe(400);

    const res5 = await postCreatePlayback(
      new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/playback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: ATTACKER_UUID }),
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(res5.status).toBe(400);

    // Valid audition creation uses verified session OWNER_UUID via service_role
    const okRes = await postAuditions(
      new NextRequest("http://localhost/api/voice/auditions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          characterSlug: "neoz",
          characterName: "Neoz",
          voiceId: "Indonesian_ReservedYoungMan",
          modelId: "minimax/speech-2.8-turbo",
          scriptText: "Selamat datang di dunia SHAA Productions.",
          executionMode: "mock_preview",
        }),
      })
    );
    expect(okRes.status).toBe(201);
    const body = (await okRes.json()) as {
      audition: { id: string; hasPrivateAudio: boolean };
      persistedToDb: boolean;
    };
    expect(body.persistedToDb).toBe(true);
    expect(body.audition.hasPrivateAudio).toBe(true);
    expect(state.auditions.get(body.audition.id)?.user_id).toBe(OWNER_UUID);
    expect(state.authenticatedAccessDenials).toHaveLength(0);
  });

  it("rejects invalid, forged, premature, expired, wrong-audition, and cross-user playback sessions", async () => {
    const livePath = `${OWNER_UUID}/auditions/neoz/speech-2.8-hd-Indonesian_BossyLeader-77.mp3`;
    state.storageObjects.set(livePath, new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01]));
    state.auditions.set(AUDITION_UUID, {
      id: AUDITION_UUID,
      user_id: OWNER_UUID,
      character_slug: "neoz",
      character_name: "Neoz",
      provider: "kiosapi_id",
      model_id: "minimax/speech-2.8-hd",
      voice_id: "Indonesian_BossyLeader",
      storage_bucket: "audio",
      storage_path: livePath,
      duration_seconds: 5.0,
      is_mock_preview: false,
      audio_accessed_at: null,
      playback_completed_at: null,
      listened_at: null,
      owner_decision: "pending",
    });

    // 1. Direct GET /audio without session+token headers -> 400 with security headers
    const noSessionAudio = await getAuditionAudio(
      new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/audio`),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(noSessionAudio.status).toBe(400);
    expect(noSessionAudio.headers.get("Cache-Control")).toBe("private, no-store");
    expect(noSessionAudio.headers.get("Referrer-Policy")).toBe("no-referrer");

    // 2. Issue legitimate playback session as OWNER_UUID -> clean endpoint URL (ZERO query token)
    const createRes = await postCreatePlayback(
      new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/playback`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(createRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    const issued = (await createRes.json()) as {
      playbackSessionId: string;
      playbackToken: string;
      audioEndpointUrl: string;
      minPlaybackMs: number;
    };
    expect(issued.minPlaybackMs).toBe(3500);
    expect(issued.audioEndpointUrl).toBe(`/api/voice/auditions/${AUDITION_UUID}/audio`);
    expect(issued.audioEndpointUrl).not.toContain("token=");
    expect(issued.audioEndpointUrl).not.toContain("session=");

    // 2B. Passing playback token or session in query string MUST be strictly rejected -> 400
    const queryStringTokenAttempt = await getAuditionAudio(
      new NextRequest(
        `http://localhost${issued.audioEndpointUrl}?session=${issued.playbackSessionId}&token=${issued.playbackToken}`
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(queryStringTokenAttempt.status).toBe(400);
    expect(((await queryStringTokenAttempt.json()) as { error: string }).error).toMatch(
      /must not be sent in query strings/i
    );

    // 3. Invalid token via HTTP headers on GET /audio -> 403
    const badTokenAudio = await getAuditionAudio(
      new NextRequest(`http://localhost${issued.audioEndpointUrl}`, {
        headers: {
          "X-SHAA-Playback-Session": issued.playbackSessionId,
          "X-SHAA-Playback-Token": "0".repeat(64),
        },
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(badTokenAudio.status).toBe(403);

    // 4. Attempting completion BEFORE audio has been accessed -> 400
    const completeBeforeAccess = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
          }),
        }
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(completeBeforeAccess.status).toBe(400);
    expect(((await completeBeforeAccess.json()) as { error: string }).error).toMatch(
      /before private audio has been accessed/i
    );

    // 5. Client attempting to inject raw `listened_at` on /playback/complete -> 400
    const spoofedListenedAt = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
            listened_at: "2026-12-06T00:00:00Z",
          }),
        }
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(spoofedListenedAt.status).toBe(400);

    // 6. Cross-user attack: ATTACKER_UUID tries to use OWNER_UUID's valid session & token headers on BOTH /audio and /complete -> 403
    state.sessionUserId = ATTACKER_UUID;
    const crossUserAudio = await getAuditionAudio(
      new NextRequest(`http://localhost${issued.audioEndpointUrl}`, {
        headers: {
          "X-SHAA-Playback-Session": issued.playbackSessionId,
          "X-SHAA-Playback-Token": issued.playbackToken,
        },
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(crossUserAudio.status).toBe(403);

    const crossUserComplete = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
          }),
        }
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(crossUserComplete.status).toBe(403);

    // Restore OWNER_UUID
    state.sessionUserId = OWNER_UUID;

    // 7. Wrong audition ID with valid session -> 400
    const wrongAuditionComplete = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${OTHER_AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
          }),
        }
      ),
      { params: Promise.resolve({ id: OTHER_AUDITION_UUID }) }
    );
    expect(wrongAuditionComplete.status).toBe(400);

    // 8. Legitimate owner streams audio via HTTP headers -> records ONLY audio_accessed_at, NOT completed!
    const streamRes = await getAuditionAudio(
      new NextRequest(`http://localhost${issued.audioEndpointUrl}`, {
        headers: {
          "X-SHAA-Playback-Session": issued.playbackSessionId,
          "X-SHAA-Playback-Token": issued.playbackToken,
        },
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(streamRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(streamRes.headers.get("X-SHAA-Audio-Accessed")).toBe("true");
    expect(streamRes.headers.get("X-SHAA-Playback-Completed")).toBe("false");
    expect(state.auditions.get(AUDITION_UUID)?.audio_accessed_at).toBeTruthy();
    expect(state.auditions.get(AUDITION_UUID)?.playback_completed_at).toBeNull();
    expect(state.auditions.get(AUDITION_UUID)?.listened_at).toBeNull();

    // 9. Premature completion immediately after access (< 3500ms elapsed) -> 400
    const tooEarlyComplete = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
          }),
        }
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(tooEarlyComplete.status).toBe(400);
    expect(((await tooEarlyComplete.json()) as { error: string }).error).toMatch(
      /too early/i
    );

    // 10. Approval after ONLY accessing audio (not yet completed) -> 400
    const approveBeforeComplete = await postApproveBible(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_UUID,
          candidateVoiceId: "Indonesian_BossyLeader",
          candidateModelId: "minimax/speech-2.8-hd",
          ownerExplicitlyApproved: true,
        }),
      })
    );
    expect(approveBeforeComplete.status).toBe(400);
    expect(((await approveBeforeComplete.json()) as { error: string }).error).toMatch(
      /playback completion is required/i
    );

    // 11. Expired playback session -> 400
    const sessionObj = state.playbackSessions.get(issued.playbackSessionId)!;
    sessionObj.expires_at = new Date(Date.now() - 10_000).toISOString();
    const expiredComplete = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
          }),
        }
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(expiredComplete.status).toBe(400);
    expect(((await expiredComplete.json()) as { error: string }).error).toMatch(/expired/i);
  });

  it("completes full verified playback session and creates version 2 without modifying locked version 1", async () => {
    const livePath = `${OWNER_UUID}/auditions/neoz/speech-2.8-hd-Indonesian_BossyLeader-99.mp3`;
    state.storageObjects.set(livePath, new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01]));

    const lockedV1Snapshot = {
      id: "vp-v1-locked",
      user_id: OWNER_UUID,
      character_id: MASCOT_CHAR_UUID,
      character_name: "Neoz",
      version: 1,
      language: "id",
      is_locked: true,
      approved_status: "approved",
      provider: "kiosapi_id",
      model_id: "minimax/speech-2.8-turbo",
      provider_voice_id: "Indonesian_ReservedYoungMan",
      approved_at: "2026-12-06T00:00:00Z",
      pitch: "medium-low",
      personality_profile: { traitsId: ["Tenang"] },
    };
    state.voiceProfiles.push({ ...lockedV1Snapshot });

    state.auditions.set(AUDITION_UUID, {
      id: AUDITION_UUID,
      user_id: OWNER_UUID,
      character_slug: "neoz",
      character_name: "Neoz",
      provider: "kiosapi_id",
      model_id: "minimax/speech-2.8-hd",
      voice_id: "Indonesian_BossyLeader",
      storage_bucket: "audio",
      storage_path: livePath,
      duration_seconds: 2.0,
      is_mock_preview: false,
      audio_accessed_at: null,
      playback_completed_at: null,
      listened_at: null,
      owner_decision: "pending",
    });

    // Step 1: Server issues playback session
    const createRes = await postCreatePlayback(
      new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/playback`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(createRes.status).toBe(201);
    const issued = (await createRes.json()) as {
      playbackSessionId: string;
      playbackToken: string;
      audioEndpointUrl: string;
    };

    // Step 2: Owner fetches private audio using HTTP headers (Authorization: Bearer also supported) -> audio_accessed_at set
    const streamRes = await getAuditionAudio(
      new NextRequest(`http://localhost${issued.audioEndpointUrl}`, {
        headers: {
          "X-SHAA-Playback-Session": issued.playbackSessionId,
          Authorization: `Bearer ${issued.playbackToken}`,
        },
      }),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(streamRes.headers.get("Referrer-Policy")).toBe("no-referrer");

    // Simulate natural elapsed playback time (> minPlaybackMs)
    const sessionRow = state.playbackSessions.get(issued.playbackSessionId)!;
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    sessionRow.audio_accessed_at = pastIso;
    state.auditions.get(AUDITION_UUID)!.audio_accessed_at = pastIso;

    // Step 3: Frontend reports playback ended -> server validates and marks completed
    const completeRes = await postCompletePlayback(
      new NextRequest(
        `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playbackSessionId: issued.playbackSessionId,
            playbackToken: issued.playbackToken,
          }),
        }
      ),
      { params: Promise.resolve({ id: AUDITION_UUID }) }
    );
    expect(completeRes.status).toBe(200);
    const completedBody = (await completeRes.json()) as {
      status: string;
      playbackCompletedAt: string;
    };
    expect(completedBody.status).toBe("completed");
    expect(completedBody.playbackCompletedAt).toBeTruthy();

    // Step 4: Explicit owner approval succeeds & inserts version 2 without modifying v1!
    const approveOk = await postApproveBible(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_UUID,
          candidateVoiceId: "Indonesian_BossyLeader",
          candidateModelId: "minimax/speech-2.8-hd",
          ownerExplicitlyApproved: true,
        }),
      })
    );
    expect(approveOk.status).toBe(200);
    const approvedJson = (await approveOk.json()) as {
      entry: { voiceVersion: number; approvedVoiceId: string; isLocked: boolean };
    };
    expect(approvedJson.entry.voiceVersion).toBe(2);
    expect(approvedJson.entry.approvedVoiceId).toBe("Indonesian_BossyLeader");
    expect(approvedJson.entry.isLocked).toBe(true);

    // Verify historical v1 is 100% unchanged across every single field!
    expect(state.voiceProfiles).toHaveLength(2);
    expect(state.voiceProfiles[0]).toEqual(lockedV1Snapshot);
    expect(state.voiceProfiles[1]?.version).toBe(2);
    expect(state.voiceProfiles[1]?.provider_voice_id).toBe("Indonesian_BossyLeader");
    expect(state.authenticatedAccessDenials).toHaveLength(0);
  });

  it("blocks mock audition approval even after completing a playback session and blocks unauthenticated requests", async () => {
    const mockPath = `${OWNER_UUID}/auditions/neoz/speech-2.8-turbo-Indonesian_ReservedYoungMan-1.wav`;
    state.storageObjects.set(mockPath, new Uint8Array([0x52, 0x49, 0x46, 0x46]));
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    state.auditions.set(AUDITION_UUID, {
      id: AUDITION_UUID,
      user_id: OWNER_UUID,
      character_slug: "neoz",
      character_name: "Neoz",
      provider: "mock_preview",
      model_id: "minimax/speech-2.8-turbo",
      voice_id: "Indonesian_ReservedYoungMan",
      storage_bucket: "audio",
      storage_path: mockPath,
      is_mock_preview: true,
      audio_accessed_at: pastIso,
      playback_completed_at: pastIso,
      listened_at: pastIso,
      owner_decision: "pending",
    });

    const approveMock = await postApproveBible(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_UUID,
          candidateVoiceId: "Indonesian_ReservedYoungMan",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
        }),
      })
    );
    expect(approveMock.status).toBe(400);
    expect(((await approveMock.json()) as { error: string }).error).toMatch(/mock preview/i);

    // Unauthenticated requests blocked with 401
    state.sessionUserId = null;
    expect(
      (
        await postCreatePlayback(
          new NextRequest(`http://localhost/api/voice/auditions/${AUDITION_UUID}/playback`, {
            method: "POST",
          }),
          { params: Promise.resolve({ id: AUDITION_UUID }) }
        )
      ).status
    ).toBe(401);
    expect(
      (
        await postCompletePlayback(
          new NextRequest(
            `http://localhost/api/voice/auditions/${AUDITION_UUID}/playback/complete`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({}),
            }
          ),
          { params: Promise.resolve({ id: AUDITION_UUID }) }
        )
      ).status
    ).toBe(401);
  });
});
