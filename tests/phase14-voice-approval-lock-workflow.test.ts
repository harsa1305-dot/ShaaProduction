import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertLockedVoiceProfileDeleteAllowed,
  assertLockedVoiceProfileRowUpdateAllowed,
  buildInitialMascotVoiceBible,
  evaluateCharacterApprovalWorkflow,
  MASCOT_APPROVAL_IDENTITIES,
  MASCOT_AUDITION_SHORTLISTS,
  VERIFIED_INDONESIAN_VOICE_PRESETS,
  VOICE_APPROVAL_MESSAGES,
} from "@/lib/voice";
import type { AuditionSampleWithUrl } from "@/lib/voice/voice-repository";

const OWNER_UUID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_UUID = "99999999-9999-4999-8999-999999999999";
const PROJECT_UUID = "3d8d0ff7-6e41-4fdc-ae46-7cccd2d2a3fe";
const FOREIGN_PROJECT_UUID = "77777777-7777-4777-8777-777777777777";
const NEOZ_CHAR_UUID = "7b0270c4-66ee-471c-8b8e-49e9716f5230";
const VARA_CHAR_UUID = "16978732-d8d6-42d4-a929-2d8da0e2ee8e";
const YUJI_CHAR_UUID = "b411668e-f848-45df-bd05-7189a3a58424";
const NEOZ_PROFILE_ID_ROW = "f4635cfb-f256-4c68-969d-a15ca73acc27";
const NEOZ_PROFILE_EN_ROW = "aad21767-bcfe-4df4-b49b-dae52e8c9841";
const AUDITION_1_UUID = "22222222-2222-4222-8222-222222222222";
const AUDITION_2_UUID = "33333333-3333-4333-8333-333333333333";

interface MockDb {
  sessionUserId: string | null;
  forceVoiceProfileWriteFail: boolean;
  users: Array<Record<string, unknown>>;
  projects: Array<Record<string, unknown>>;
  characters: Array<Record<string, unknown>>;
  voiceProfiles: Array<Record<string, unknown>>;
  auditions: Map<string, Record<string, unknown>>;
  playbackSessions: Map<string, Record<string, unknown>>;
  npcAssignments: Array<Record<string, unknown>>;
  storageObjects: Map<string, Uint8Array>;
}

const db: MockDb = {
  sessionUserId: OWNER_UUID,
  forceVoiceProfileWriteFail: false,
  users: [],
  projects: [],
  characters: [],
  voiceProfiles: [],
  auditions: new Map(),
  playbackSessions: new Map(),
  npcAssignments: [],
  storageObjects: new Map(),
};

type QueryRes = { data: unknown; error: { code?: string; message: string } | null };

function buildMockQuery(table: string) {
  const filters: Array<(r: Record<string, unknown>) => boolean> = [];
  let orderCol: string | null = null;
  let orderAsc = true;
  let limitN: number | null = null;
  let op: "select" | "insert" | "update" | "delete" = "select";
  let payload: Record<string, unknown> | null = null;

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === "users") return db.users;
    if (table === "projects") return db.projects;
    if (table === "characters") return db.characters;
    if (table === "voice_profiles") return db.voiceProfiles;
    if (table === "voice_auditions") return Array.from(db.auditions.values());
    if (table === "voice_audition_playback_sessions") {
      return Array.from(db.playbackSessions.values());
    }
    if (table === "npc_voice_assignments") return db.npcAssignments;
    return [];
  };

  const selectRows = () => {
    let rows = getRows().filter((r) => filters.every((f) => f(r)));
    if (orderCol) {
      const col = orderCol;
      rows = [...rows].sort((a, b) => {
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
    if (limitN !== null) rows = rows.slice(0, limitN);
    return rows;
  };

  const exec = async (mode: "many" | "single" | "maybeSingle"): Promise<QueryRes> => {
    if (op === "select") {
      const rows = selectRows();
      if (mode === "single") {
        return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: "Not found" } };
      }
      if (mode === "maybeSingle") return { data: rows[0] ?? null, error: null };
      return { data: rows, error: null };
    }

    if (op === "insert" && payload) {
      if (table === "voice_profiles" && db.forceVoiceProfileWriteFail) {
        return { data: null, error: { code: "50000", message: "Simulated DB write failure" } };
      }
      // Enforce PostgreSQL UNIQUE (character_id, version, language) on voice_profiles!
      if (table === "voice_profiles") {
        const dup = db.voiceProfiles.some(
          (r) =>
            r.character_id === payload!.character_id &&
            r.version === payload!.version &&
            r.language === payload!.language
        );
        if (dup) {
          return {
            data: null,
            error: {
              code: "23505",
              message: "duplicate key value violates unique constraint voice_profiles_character_id_version_language_key",
            },
          };
        }
      }
      const row = { id: crypto.randomUUID(), ...payload };
      if (table === "voice_profiles") db.voiceProfiles.push(row);
      else if (table === "voice_auditions") db.auditions.set(String(row.id), row);
      else if (table === "voice_audition_playback_sessions") {
        db.playbackSessions.set(String(row.id), row);
      } else if (table === "npc_voice_assignments") db.npcAssignments.push(row);
      return { data: mode === "many" ? [row] : row, error: null };
    }

    if (op === "update" && payload) {
      if (table === "voice_profiles" && db.forceVoiceProfileWriteFail) {
        return { data: null, error: { code: "50000", message: "Simulated DB update failure" } };
      }
      const targets = selectRows();
      for (const row of targets) {
        if (table === "voice_profiles") {
          try {
            assertLockedVoiceProfileRowUpdateAllowed(row, { ...row, ...payload });
          } catch (err) {
            return { data: null, error: { message: err instanceof Error ? err.message : "Immutable" } };
          }
          const nextCandidate = { ...row, ...payload };
          const dup = db.voiceProfiles.some(
            (other) =>
              other.id !== row.id &&
              other.character_id === nextCandidate.character_id &&
              other.version === nextCandidate.version &&
              other.language === nextCandidate.language
          );
          if (dup) {
            return {
              data: null,
              error: {
                code: "23505",
                message: "duplicate key value violates unique constraint voice_profiles_character_id_version_language_key",
              },
            };
          }
        }
        Object.assign(row, payload);
      }
      return { data: targets, error: null };
    }

    if (op === "delete") {
      const targets = selectRows();
      if (table === "voice_profiles") {
        for (const r of targets) assertLockedVoiceProfileDeleteAllowed(r);
        const ids = new Set(targets.map((r) => r.id));
        db.voiceProfiles = db.voiceProfiles.filter((r) => !ids.has(r.id));
      } else if (table === "npc_voice_assignments") {
        const ids = new Set(targets.map((r) => r.id));
        db.npcAssignments = db.npcAssignments.filter((r) => !ids.has(r.id));
      }
      return { data: targets, error: null };
    }

    return { data: null, error: null };
  };

  const b = {
    select: () => b,
    insert: (p: Record<string, unknown>) => {
      op = "insert";
      payload = p;
      return b;
    },
    update: (p: Record<string, unknown>) => {
      op = "update";
      payload = p;
      return b;
    },
    delete: () => {
      op = "delete";
      return b;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return b;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
      return b;
    },
    order: (col: string, opts?: { ascending?: boolean }) => {
      orderCol = col;
      orderAsc = opts?.ascending !== false;
      return b;
    },
    limit: (n: number) => {
      limitN = n;
      return b;
    },
    single: () => exec("single"),
    maybeSingle: () => exec("maybeSingle"),
    then: <T1 = QueryRes, T2 = never>(
      ok?: ((v: QueryRes) => T1 | PromiseLike<T1>) | null,
      err?: ((e: unknown) => T2 | PromiseLike<T2>) | null
    ) => exec("many").then(ok, err),
  };
  return b;
}

function makeClient() {
  return {
    auth: {
      getUser: async () =>
        db.sessionUserId
          ? { data: { user: { id: db.sessionUserId, email: "owner@shaa.studio" } }, error: null }
          : { data: { user: null }, error: { message: "Not authenticated" } },
    },
    from: (table: string) => buildMockQuery(table),
    storage: {
      listBuckets: async () => ({ data: [{ id: "audio", public: false }], error: null }),
      from: () => ({
        list: async (folder: string) => {
          const prefix = `${folder}/`;
          return {
            data: Array.from(db.storageObjects.entries())
              .filter(([k]) => k.startsWith(prefix))
              .map(([k, v]) => ({ name: k.slice(prefix.length), metadata: { size: v.byteLength } })),
            error: null,
          };
        },
        download: async (p: string) => {
          const bytes = db.storageObjects.get(p);
          return bytes
            ? { data: new Blob([Buffer.from(bytes)]), error: null }
            : { data: null, error: { message: "Not found" } };
        },
      }),
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => makeClient()),
  createSupabaseAdminClient: vi.fn(() => makeClient()),
}));

function makeAudition(overrides: Partial<AuditionSampleWithUrl> = {}): AuditionSampleWithUrl {
  return {
    id: AUDITION_1_UUID,
    characterSlug: "neoz",
    characterName: "Neoz",
    provider: "kiosapi_id",
    modelId: "minimax/speech-2.8-turbo",
    voiceId: "Indonesian_BossyLeader",
    language: "id",
    sampleType: "character_script",
    scriptText: "Jangan bergerak gegabah.",
    inputChars: 24,
    speed: 0.92,
    storageBucket: "audio",
    storagePath: `${OWNER_UUID}/auditions/neoz/speech-2.8-turbo-Indonesian_BossyLeader-1.mp3`,
    contentType: "audio/mpeg",
    durationSeconds: 3.2,
    estimatedCostIdr: 60,
    actualCostIdr: 60,
    isMockPreview: false,
    evaluationScores: {},
    overallScore: null,
    evaluationNotes: "",
    audioAccessedAt: null,
    playbackCompletedAt: null,
    listenedAt: null,
    ownerDecision: "pending",
    createdAt: "2026-12-13T07:00:00Z",
    hasPrivateAudio: true,
    ...overrides,
  };
}

describe("Phase 14 — Voice Audition Approval & Lock Workflow", () => {
  beforeEach(() => {
    db.sessionUserId = OWNER_UUID;
    db.forceVoiceProfileWriteFail = false;
    db.users = [{ id: OWNER_UUID, email: "owner@shaa.studio", role: "owner" }];
    db.projects = [
      { id: PROJECT_UUID, user_id: OWNER_UUID, title: "mitologi yunani" },
      { id: FOREIGN_PROJECT_UUID, user_id: OTHER_USER_UUID, title: "other" },
    ];
    db.characters = [
      { id: NEOZ_CHAR_UUID, user_id: OWNER_UUID, slug: "neoz", name: "Neoz", is_official_mascot: true },
      { id: VARA_CHAR_UUID, user_id: OWNER_UUID, slug: "vara", name: "Vara", is_official_mascot: true },
      { id: YUJI_CHAR_UUID, user_id: OWNER_UUID, slug: "yuji", name: "Yuji", is_official_mascot: true },
    ];
    // Mirror exact live Supabase Production dual-language v1 draft rows (en row FIRST to expose UNIQUE bug!)
    db.voiceProfiles = [
      {
        id: NEOZ_PROFILE_EN_ROW,
        user_id: OWNER_UUID,
        character_id: NEOZ_CHAR_UUID,
        character_name: "",
        version: 1,
        language: "en",
        provider: "minimax_speech",
        model_id: "minimax/speech-2.8-turbo",
        provider_voice_id: null,
        approved_status: "draft",
        is_locked: false,
        approved_at: null,
        personality_profile: {},
      },
      {
        id: NEOZ_PROFILE_ID_ROW,
        user_id: OWNER_UUID,
        character_id: NEOZ_CHAR_UUID,
        character_name: "",
        version: 1,
        language: "id",
        provider: "minimax_speech",
        model_id: "minimax/speech-2.8-turbo",
        provider_voice_id: null,
        approved_status: "draft",
        is_locked: false,
        approved_at: null,
        personality_profile: {},
      },
    ];
    db.auditions.clear();
    db.playbackSessions.clear();
    db.npcAssignments = [];
    db.storageObjects.clear();
  });

  it("1. enforces strict DRAFT -> AUDITION -> SELECTED -> APPROVED & LOCKED workflow and zero auto-selected presets", () => {
    // All 3 official mascots have explicit identity descriptions & shortlists with zero auto-locked voices
    expect(MASCOT_APPROVAL_IDENTITIES.map((m) => m.slug)).toEqual(["neoz", "vara", "yuji"]);
    expect(VERIFIED_INDONESIAN_VOICE_PRESETS).toHaveLength(9);
    expect(MASCOT_AUDITION_SHORTLISTS.neoz).toContain("Indonesian_BossyLeader");
    expect(MASCOT_AUDITION_SHORTLISTS.vara).toContain("Indonesian_CalmWoman");
    expect(MASCOT_AUDITION_SHORTLISTS.yuji).toContain("Indonesian_DeterminedBoy");

    const draftBible = buildInitialMascotVoiceBible();
    const neozDraft = draftBible.find((m) => m.characterSlug === "neoz")!;
    expect(neozDraft.approvedVoiceId).toBeNull();
    expect(neozDraft.isLocked).toBe(false);

    // Stage 1: DRAFT (no live audition) -> approval button MUST NOT appear
    const stDraft = evaluateCharacterApprovalWorkflow({
      entry: neozDraft,
      characterAuditions: [],
      selectedCandidate: null,
    });
    expect(stDraft.stage).toBe("draft");
    expect(stDraft.canSelectCandidate).toBe(false);
    expect(stDraft.showApprovalButton).toBe(false);

    // Stage 1b: Mock preview ONLY (even if listened!) -> STILL draft, CANNOT select or approve
    const listenedMock = makeAudition({
      isMockPreview: true,
      provider: "mock_preview",
      audioAccessedAt: "2026-12-13T07:01:00Z",
      playbackCompletedAt: "2026-12-13T07:01:05Z",
      listenedAt: "2026-12-13T07:01:05Z",
    });
    const stMockOnly = evaluateCharacterApprovalWorkflow({
      entry: neozDraft,
      characterAuditions: [listenedMock],
      selectedCandidate: null,
    });
    expect(stMockOnly.stage).toBe("draft");
    expect(stMockOnly.hasMockOnlyAuditions).toBe(true);
    expect(stMockOnly.canSelectCandidate).toBe(false);
    expect(stMockOnly.showApprovalButton).toBe(false);

    // Stage 2: AUDITION (live MP3 created, NOT listened yet) -> cannot select or approve yet
    const unlistenedLive = makeAudition();
    const stAuditionUnlistened = evaluateCharacterApprovalWorkflow({
      entry: neozDraft,
      characterAuditions: [unlistenedLive],
      selectedCandidate: null,
    });
    expect(stAuditionUnlistened.stage).toBe("audition");
    expect(stAuditionUnlistened.canSelectCandidate).toBe(false);
    expect(stAuditionUnlistened.showApprovalButton).toBe(false);

    // Stage 2b: AUDITION (live MP3 listened, NOT yet clicked "Pilih Suara Ini") -> canSelect true, approval button STILL hidden
    const listenedLive = makeAudition({
      audioAccessedAt: "2026-12-13T07:01:00Z",
      playbackCompletedAt: "2026-12-13T07:01:05Z",
      listenedAt: "2026-12-13T07:01:05Z",
    });
    const stAuditionListened = evaluateCharacterApprovalWorkflow({
      entry: neozDraft,
      characterAuditions: [listenedLive],
      selectedCandidate: null,
    });
    expect(stAuditionListened.stage).toBe("audition");
    expect(stAuditionListened.canSelectCandidate).toBe(true);
    expect(stAuditionListened.showApprovalButton).toBe(false);

    // Stage 3: SELECTED (owner clicked "Pilih Suara Ini" on listened live audition) -> approval button NOW visible & active
    const stSelected = evaluateCharacterApprovalWorkflow({
      entry: neozDraft,
      characterAuditions: [listenedLive],
      selectedCandidate: {
        auditionId: listenedLive.id,
        voiceId: listenedLive.voiceId,
        modelId: listenedLive.modelId,
        speed: listenedLive.speed,
      },
    });
    expect(stSelected.stage).toBe("selected");
    expect(stSelected.canApproveAndLock).toBe(true);
    expect(stSelected.showApprovalButton).toBe(true);

    // Stage 4: APPROVED & LOCKED (DB-verified row) -> hides approval button, exposes Unlock/Change button
    const stLocked = evaluateCharacterApprovalWorkflow({
      entry: {
        isLocked: true,
        approvedStatus: "approved",
        approvedVoiceId: "Indonesian_BossyLeader",
      },
      characterAuditions: [listenedLive],
      selectedCandidate: null,
    });
    expect(stLocked.stage).toBe("approved_locked");
    expect(stLocked.isApprovedAndLocked).toBe(true);
    expect(stLocked.showApprovalButton).toBe(false);
    expect(stLocked.showUnlockButton).toBe(true);
  });

  it("2. approves & locks Voice ID safely on dual-language (id+en) v1 draft rows, re-reads Supabase DB, and protects locked profiles until explicit unlock", async () => {
    const { POST: postApprove } = await import("@/app/api/voice/bible/approve/route");
    const { POST: postUnlock } = await import("@/app/api/voice/bible/unlock/route");
    const { GET: getAuditionsState } = await import("@/app/api/voice/auditions/route");

    const mp3Path1 = `${OWNER_UUID}/auditions/neoz/speech-2.8-turbo-Indonesian_BossyLeader-1.mp3`;
    const mp3Path2 = `${OWNER_UUID}/auditions/neoz/speech-2.8-turbo-Indonesian_ReservedYoungMan-2.mp3`;
    db.storageObjects.set(mp3Path1, new Uint8Array([0x49, 0x44, 0x33, 0x03]));
    db.storageObjects.set(mp3Path2, new Uint8Array([0x49, 0x44, 0x33, 0x03]));

    const nowIso = "2026-12-13T07:20:00Z";
    db.auditions.set(AUDITION_1_UUID, {
      id: AUDITION_1_UUID,
      user_id: OWNER_UUID,
      character_slug: "neoz",
      character_name: "Neoz",
      provider: "kiosapi_id",
      model_id: "minimax/speech-2.8-turbo",
      voice_id: "Indonesian_BossyLeader",
      language: "id",
      storage_bucket: "audio",
      storage_path: mp3Path1,
      duration_seconds: 3.0,
      speed: 0.92,
      is_mock_preview: false,
      audio_accessed_at: nowIso,
      playback_completed_at: nowIso,
      listened_at: nowIso,
      owner_decision: "pending",
    });
    db.playbackSessions.set("sess-1", {
      id: "sess-1",
      user_id: OWNER_UUID,
      audition_id: AUDITION_1_UUID,
      status: "completed",
      audio_accessed_at: nowIso,
      completed_at: nowIso,
    });

    // Reject foreign projectId ownership
    const badProjectRes = await postApprove(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_1_UUID,
          candidateVoiceId: "Indonesian_BossyLeader",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
          projectId: FOREIGN_PROJECT_UUID,
          requireUnlocked: true,
        }),
      })
    );
    expect(badProjectRes.status).toBe(400);

    // If DB write fails, profile MUST NOT become approved/locked
    db.forceVoiceProfileWriteFail = true;
    const failedWriteRes = await postApprove(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_1_UUID,
          candidateVoiceId: "Indonesian_BossyLeader",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
          projectId: PROJECT_UUID,
          voiceProfileId: NEOZ_PROFILE_ID_ROW,
          requireUnlocked: true,
        }),
      })
    );
    expect(failedWriteRes.status).toBe(500);
    expect(db.voiceProfiles.every((r) => r.is_locked === false && r.approved_status === "draft")).toBe(true);

    // Real owner approval succeeds cleanly without 23505 collision against the `en` v1 draft row!
    db.forceVoiceProfileWriteFail = false;
    const approveRes = await postApprove(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_1_UUID,
          candidateVoiceId: "Indonesian_BossyLeader",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
          projectId: PROJECT_UUID,
          voiceProfileId: NEOZ_PROFILE_ID_ROW,
          requireUnlocked: true,
        }),
      })
    );
    expect(approveRes.status).toBe(200);
    const approvedJson = (await approveRes.json()) as {
      voiceProfileId: string;
      approvedBy: string;
      projectId: string;
      verifiedFromDb: boolean;
      entry: {
        approvedVoiceId: string;
        approvedStatus: string;
        isLocked: boolean;
        voiceVersion: number;
      };
    };
    expect(approvedJson.verifiedFromDb).toBe(true);
    expect(approvedJson.voiceProfileId).toBe(NEOZ_PROFILE_ID_ROW);
    expect(approvedJson.approvedBy).toBe(OWNER_UUID);
    expect(approvedJson.projectId).toBe(PROJECT_UUID);
    expect(approvedJson.entry.approvedVoiceId).toBe("Indonesian_BossyLeader");
    expect(approvedJson.entry.approvedStatus).toBe("approved");
    expect(approvedJson.entry.isLocked).toBe(true);
    expect(approvedJson.entry.voiceVersion).toBe(1);

    // Re-read GET /api/voice/auditions confirms Supabase state matches UI state
    const stateRes = await getAuditionsState();
    expect(stateRes.status).toBe(200);
    const freshSnap = (await stateRes.json()) as {
      mascotBible: Array<{ characterSlug: string; isLocked: boolean; approvedVoiceId: string | null }>;
    };
    const neozFresh = freshSnap.mascotBible.find((m) => m.characterSlug === "neoz")!;
    expect(neozFresh.isLocked).toBe(true);
    expect(neozFresh.approvedVoiceId).toBe("Indonesian_BossyLeader");

    // Prepare 2nd live audition to test locked profile protection
    db.auditions.set(AUDITION_2_UUID, {
      id: AUDITION_2_UUID,
      user_id: OWNER_UUID,
      character_slug: "neoz",
      character_name: "Neoz",
      provider: "kiosapi_id",
      model_id: "minimax/speech-2.8-turbo",
      voice_id: "Indonesian_ReservedYoungMan",
      language: "id",
      storage_bucket: "audio",
      storage_path: mp3Path2,
      duration_seconds: 3.0,
      speed: 0.92,
      is_mock_preview: false,
      audio_accessed_at: nowIso,
      playback_completed_at: nowIso,
      listened_at: nowIso,
      owner_decision: "pending",
    });
    db.playbackSessions.set("sess-2", {
      id: "sess-2",
      user_id: OWNER_UUID,
      audition_id: AUDITION_2_UUID,
      status: "completed",
      audio_accessed_at: nowIso,
      completed_at: nowIso,
    });

    // Direct overwrite on LOCKED profile with requireUnlocked=true MUST be rejected with 409!
    const blockedOverwrite = await postApprove(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_2_UUID,
          candidateVoiceId: "Indonesian_ReservedYoungMan",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
          projectId: PROJECT_UUID,
          requireUnlocked: true,
        }),
      })
    );
    expect(blockedOverwrite.status).toBe(409);
    const blockedJson = (await blockedOverwrite.json()) as { code: string };
    expect(blockedJson.code).toBe("VOICE_PROFILE_LOCKED");

    // Explicit owner-authorized unlock appends immutable v2 (`auditioning`, `is_locked: false`)
    const unlockRes = await postUnlock(
      new NextRequest("http://localhost/api/voice/bible/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          reason: "Owner ingin mencoba nada yang lebih tenang",
          projectId: PROJECT_UUID,
          ownerExplicitlyRequestedUnlock: true,
        }),
      })
    );
    expect(unlockRes.status).toBe(200);
    const unlockJson = (await unlockRes.json()) as {
      unlockedVersion: number;
      previousLockedVoiceId: string;
      verifiedFromDb: boolean;
      entry: { isLocked: boolean; approvedStatus: string; unlockedForChange: boolean };
    };
    expect(unlockJson.verifiedFromDb).toBe(true);
    expect(unlockJson.unlockedVersion).toBe(2);
    expect(unlockJson.previousLockedVoiceId).toBe("Indonesian_BossyLeader");
    expect(unlockJson.entry.isLocked).toBe(false);
    expect(unlockJson.entry.approvedStatus).toBe("auditioning");

    // Now owner can approve & lock v2 cleanly while v1 stays immutable!
    const v2ApproveRes = await postApprove(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          auditionId: AUDITION_2_UUID,
          candidateVoiceId: "Indonesian_ReservedYoungMan",
          candidateModelId: "minimax/speech-2.8-turbo",
          ownerExplicitlyApproved: true,
          projectId: PROJECT_UUID,
          requireUnlocked: true,
        }),
      })
    );
    expect(v2ApproveRes.status).toBe(200);
    const v2Json = (await v2ApproveRes.json()) as {
      entry: { voiceVersion: number; approvedVoiceId: string; isLocked: boolean };
    };
    expect(v2Json.entry.voiceVersion).toBe(2);
    expect(v2Json.entry.approvedVoiceId).toBe("Indonesian_ReservedYoungMan");
    expect(v2Json.entry.isLocked).toBe(true);

    // Historical v1 locked row remained 100% intact
    const v1Row = db.voiceProfiles.find((r) => r.id === NEOZ_PROFILE_ID_ROW)!;
    expect(v1Row.is_locked).toBe(true);
    expect(v1Row.provider_voice_id).toBe("Indonesian_BossyLeader");
  });

  it("3. rejects unauthenticated/non-owner calls with 401/403 on approve and unlock routes", async () => {
    const { POST: postApprove } = await import("@/app/api/voice/bible/approve/route");
    const { POST: postUnlock } = await import("@/app/api/voice/bible/unlock/route");

    db.sessionUserId = null;
    const unauthApprove = await postApprove(
      new NextRequest("http://localhost/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetMascot: "neoz" }),
      })
    );
    expect(unauthApprove.status).toBe(401);

    const unauthUnlock = await postUnlock(
      new NextRequest("http://localhost/api/voice/bible/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          reason: "unauthorized",
          ownerExplicitlyRequestedUnlock: true,
        }),
      })
    );
    expect(unauthUnlock.status).toBe(401);

    // Authenticated non-owner -> 403
    db.sessionUserId = OTHER_USER_UUID;
    const nonOwnerUnlock = await postUnlock(
      new NextRequest("http://localhost/api/voice/bible/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetMascot: "neoz",
          reason: "non-owner attempt",
          ownerExplicitlyRequestedUnlock: true,
        }),
      })
    );
    expect(nonOwnerUnlock.status).toBe(403);
  });

  it("4. confirms VoiceAuditionStudio & VoiceApprovalWorkflowBoard expose explicit UX messages, DB re-fetch, and zero auto-selected NPC presets", () => {
    const studioSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/VoiceAuditionStudio.tsx"),
      "utf8"
    );
    const boardSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/VoiceApprovalWorkflowBoard.tsx"),
      "utf8"
    );

    // Never auto-select Indonesian_SweetGirl for NPC
    expect(studioSrc).not.toContain('useState<KiosApiIdIndonesianVoiceId>(\n    "Indonesian_SweetGirl"');
    expect(studioSrc).toContain("refreshFromDatabase");
    expect(studioSrc).toContain("Live MP3 Kiosapi.id: AKTIF");

    // Board renders explicit buttons & messages
    expect(boardSrc).toContain("Pilih Suara Ini");
    expect(boardSrc).toContain("Setujui & Kunci Voice ID");
    expect(boardSrc).toContain("Buka Kunci / Ganti Suara");
    expect(boardSrc).toContain("/api/voice/bible/approve");
    expect(boardSrc).toContain("/api/voice/bible/unlock");
    expect(VOICE_APPROVAL_MESSAGES.auditionCreated.id).toBe("Audisi berhasil dibuat.");
    expect(VOICE_APPROVAL_MESSAGES.listenFirst.id).toBe("Silakan dengarkan audisi terlebih dahulu.");
    expect(VOICE_APPROVAL_MESSAGES.candidateSelected.id).toBe("Kandidat suara berhasil dipilih.");
    expect(VOICE_APPROVAL_MESSAGES.approvedAndLocked.id).toBe("Voice ID berhasil disetujui dan dikunci.");
    expect(VOICE_APPROVAL_MESSAGES.approvalFailed.id).toBe("Gagal menyimpan persetujuan. Silakan coba lagi.");
  });
});
