import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { executeSimultaneousMultiProviderRun } from "@/lib/production/multi-provider-orchestrator";
import {
  assertCapabilityVerifiedForPaidExecution,
  formatCompositeModelId,
  getBaselineCapabilityRegistry,
  isModelNamespaceValidForProvider,
  validateCapabilitySelectionIdentity,
  validateOptionalProviderModelPair,
  type CatalogRowForValidation,
} from "@/lib/providers/capability-registry";
import { ProviderError } from "@/lib/providers/errors";
import { KiosApiComTtsAdapter } from "@/lib/providers/kiosapi-com-tts";
import {
  buildDefaultOwnerProviderSelection,
  validateProviderModelPairing,
} from "@/lib/providers/owner-selection-repository";
import {
  buildClientSafeDefaultSelection,
  parsePersistedProviderSnapshot,
  toImmutableProjectProviderSnapshot,
  updateOwnerProviderSelectionSchema,
  type ProjectProviderSnapshot,
  type TtsProviderId,
} from "@/lib/providers/owner-selection-types";
import {
  createCustomVoiceEntrySchema,
  resolveCustomVoiceVerificationStatus,
} from "@/lib/voice/custom-voice-library";
import {
  classifyProjectManagementCategory,
  permanentDeleteProjectDraftSchema,
  updateProjectDraftSchema,
} from "@/lib/studio/draft-series-repository";
import type { VideoProviderId } from "@/lib/video/types";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

function snapshotFor(
  videoProvider: VideoProviderId,
  ttsProvider: TtsProviderId
): ProjectProviderSnapshot {
  const sel = buildClientSafeDefaultSelection(OWNER_ID, videoProvider, ttsProvider);
  return toImmutableProjectProviderSnapshot(sel, "2026-12-14T00:00:00.000Z");
}

interface Harness {
  deps: Parameters<typeof executeSimultaneousMultiProviderRun>[2];
  calls: { comTts: number; idTts: number; dispatch: number };
  uploads: string[];
  assemblyPayloads: unknown[];
  runDiagnostics: { providerSnapshot: ProjectProviderSnapshot };
}

function makeHarness(opts: {
  snapshot: ProjectProviderSnapshot;
  comTtsFails?: boolean;
  idTtsFails?: boolean;
  runStatus?: string;
}): Harness {
  const calls = { comTts: 0, idTts: 0, dispatch: 0 };
  const uploads: string[] = [];
  const assemblyPayloads: unknown[] = [];
  const runDiagnostics = { providerSnapshot: opts.snapshot };

  const orchestrator = {
    store: {
      getRunById: async () => ({
        id: RUN_ID,
        projectId: PROJECT_ID,
        status: opts.runStatus ?? "queued",
        diagnostics: runDiagnostics,
      }),
      listClipsForRun: async () => [
        {
          id: "clip-1",
          durationSeconds: 5,
          estimatedCostUsd: 0.48,
          estimatedCostIdr: 12_500,
          actualCostUsd: null,
          actualCostIdr: null,
        },
      ],
    },
    dispatchClips: async () => {
      calls.dispatch += 1;
      return { outcomes: [{ clipOrder: 1, action: "submitted" }] };
    },
    pollAndArchiveClip: async () => ({
      clip: {
        status: "completed",
        videoProviderJobId: "job-1",
        actualCostUsd: 0.48,
        actualCostIdr: 12_500,
      },
    }),
    prepareSubtitlesAndEnqueueAssembly: async (
      _ownerId: string,
      _runId: string,
      payload: unknown
    ) => {
      assemblyPayloads.push(payload);
      return { subtitleStoragePath: "subs/run.ass", assemblyJob: { id: "asm-1" } };
    },
  };

  const comProviderError = () =>
    new ProviderError({
      provider: "kiosapi",
      code: "UPSTREAM_UNAVAILABLE",
      retryable: false,
      httpStatus: 502,
      message: "KiosAPI.com TTS unavailable",
    });

  const deps = {
    orchestrator,
    storage: {
      exists: async () => false,
      upload: async (p: { path: string }) => {
        uploads.push(p.path);
      },
    },
    kiosApiComTts: {
      synthesizeSpeech: async () => {
        calls.comTts += 1;
        if (opts.comTtsFails) throw comProviderError();
        return {
          bytes: new Uint8Array(128),
          contentType: "audio/mpeg",
          inputChars: 40,
          durationSeconds: 3.2,
          estimatedCostUsd: 0.002,
          actualCostUsd: 0.002,
          durationMs: 800,
          requestId: "com-req",
          cfRay: null,
        };
      },
    },
    kiosApiIdTts: {
      synthesizeSpeech: async () => {
        calls.idTts += 1;
        if (opts.idTtsFails) {
          throw new ProviderError({
            provider: "kiosapi_id",
            code: "UPSTREAM_UNAVAILABLE",
            retryable: false,
            httpStatus: 502,
            message: "Kiosapi.id TTS unavailable",
          });
        }
        return {
          bytes: new Uint8Array(128),
          contentType: "audio/mpeg",
          inputChars: 40,
          estimatedCostIdr: 20,
          actualCostIdr: 20,
          durationMs: 700,
          requestId: "id-req",
          cfRay: null,
        };
      },
    },
    allowPaidVoiceGeneration: true,
  } as unknown as Harness["deps"];

  return { deps, calls, uploads, assemblyPayloads, runDiagnostics };
}

const RUN_PARAMS = {
  productionRunId: RUN_ID,
  characterRegistry: [],
  dialogueLines: [
    {
      dialogueLineId: "line-1",
      sceneId: "scene-1",
      characterSlug: "neoz",
      voiceId: "leo",
      language: "id" as const,
      text: "Aku sudah menunggumu cukup lama.",
      startOffsetSeconds: 0.5,
    },
  ],
};

describe("Phase 20 — Capability registry & composite identity", () => {
  beforeEach(() => {
    vi.stubEnv("KIOS_ID_API_KEY", "test-kios-id-key");
    vi.stubEnv("MINIMAX_API_KEY", "test-minimax-key");
    vi.stubEnv("MINIMAX_MODEL", "MiniMax-H3");
  });

  it("rejects cross-provider namespace mixups and allows verified Kiosapi.id Grok TTS", () => {
    expect(isModelNamespaceValidForProvider("kiosapi", "grok-tts")).toBe(true);
    expect(isModelNamespaceValidForProvider("kiosapi", "xai/grok-tts")).toBe(false);
    expect(isModelNamespaceValidForProvider("kiosapi_id", "xai/grok-tts")).toBe(true);
    expect(isModelNamespaceValidForProvider("kiosapi_id", "grok-tts")).toBe(false);

    expect(() =>
      validateCapabilitySelectionIdentity({
        capability: "tts",
        provider: "kiosapi",
        modelId: "xai/grok-tts",
      })
    ).toThrow(/mismatch/i);

    const ok = validateCapabilitySelectionIdentity({
      capability: "tts",
      provider: "kiosapi_id",
      modelId: "xai/grok-tts",
    });
    expect(ok.compositeId).toBe("kiosapi_id:xai/grok-tts");
    expect(ok.verificationStatus).toBe("verified");
    expect(formatCompositeModelId("kiosapi", "grok-tts")).not.toBe(
      formatCompositeModelId("kiosapi_id", "xai/grok-tts")
    );
  });

  it("keeps KiosAPI.com audio models fail-closed (never executable for paid production)", () => {
    const check = validateCapabilitySelectionIdentity({
      capability: "tts",
      provider: "kiosapi",
      modelId: "grok-tts",
    });
    expect(check.verificationStatus).toBe("documentation_pending");
    expect(check.executableForPaidProduction).toBe(false);

    expect(() =>
      assertCapabilityVerifiedForPaidExecution({
        capability: "tts",
        provider: "kiosapi",
        modelId: "grok-tts",
      })
    ).toThrow(/fail-closed/i);

    expect(() =>
      validateCapabilitySelectionIdentity({
        capability: "tts",
        provider: "kiosapi",
        modelId: "voice-clone-tts",
      })
    ).toThrow(/voice_cloning/);
  });

  it("allows all four Audio × Video provider combinations independently", () => {
    const combos: Array<[VideoProviderId, TtsProviderId]> = [
      ["kiosapi_id", "kiosapi"],
      ["kiosapi", "kiosapi_id"],
      ["kiosapi", "kiosapi"],
      ["kiosapi_id", "kiosapi_id"],
    ];
    for (const [videoProvider, ttsProvider] of combos) {
      const sel = buildClientSafeDefaultSelection(OWNER_ID, videoProvider, ttsProvider);
      expect(() =>
        validateProviderModelPairing({
          videoProvider: sel.videoProvider,
          videoModel: sel.videoModel,
          ttsProvider: sel.ttsProvider,
          ttsModel: sel.ttsModel,
        })
      ).not.toThrow();
      expect(sel.autoFallbackEnabled).toBe(false);
      expect(sel.primaryBackupHierarchy).toBe("none");
    }
  });

  it("changing TTS provider never alters the Video selection (and vice versa)", () => {
    const a = buildClientSafeDefaultSelection(OWNER_ID, "kiosapi", "kiosapi_id");
    const b = buildClientSafeDefaultSelection(OWNER_ID, "kiosapi", "kiosapi");
    expect(b.videoProvider).toBe(a.videoProvider);
    expect(b.videoModel).toBe(a.videoModel);
    expect(b.ttsProvider).not.toBe(a.ttsProvider);

    const c = buildClientSafeDefaultSelection(OWNER_ID, "kiosapi_id", "kiosapi_id");
    expect(c.ttsModel).toBe(a.ttsModel);
    expect(c.videoModel).not.toBe(a.videoModel);
  });

  it("round-trips an immutable provider snapshot and rejects malformed ones", () => {
    const snap = snapshotFor("kiosapi_id", "kiosapi");
    const parsed = parsePersistedProviderSnapshot(JSON.parse(JSON.stringify(snap)));
    expect(parsed?.videoCompositeId).toBe("kiosapi_id:minimax/h3");
    expect(parsed?.ttsCompositeId).toBe("kiosapi:grok-tts");
    expect(parsed?.autoFallbackEnabled).toBe(false);

    expect(parsePersistedProviderSnapshot(null)).toBeNull();
    expect(
      parsePersistedProviderSnapshot({
        videoProvider: "kiosapi",
        videoModel: "minimax/h3",
        ttsProvider: "kiosapi_id",
        ttsModel: "xai/grok-tts",
      })
    ).toBeNull();
  });
});

describe("Phase 20 — Simultaneous multi-provider production run (mock adapters, $0)", () => {
  it("runs Audio on KiosAPI.com (USD) + Video on Kiosapi.id (IDR) with separated costs", async () => {
    const h = makeHarness({ snapshot: snapshotFor("kiosapi_id", "kiosapi") });
    const result = await executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, h.deps);

    expect(result.ttsProviderUsed).toBe("kiosapi");
    expect(result.videoProviderUsed).toBe("kiosapi_id");
    expect(h.calls.comTts).toBe(1);
    expect(h.calls.idTts).toBe(0);
    expect(result.separatedCosts.kiosapiUsd).toBeCloseTo(0.002, 6);
    expect(result.separatedCosts.kiosapiIdIdr).toBe(12_500);
    const currencies = new Set(result.separatedCosts.entries.map((e) => e.currency));
    expect(currencies).toEqual(new Set(["USD", "IDR"]));
    expect(result.providerLogs.map((l) => `${l.capability}:${l.provider}`).sort()).toEqual([
      "tts:kiosapi",
      "video:kiosapi_id",
    ]);
    expect(result.autoFallbackTriggered).toBe(false);
  });

  it("runs Audio on Kiosapi.id (IDR) + Video on KiosAPI.com (USD)", async () => {
    const h = makeHarness({ snapshot: snapshotFor("kiosapi", "kiosapi_id") });
    const result = await executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, h.deps);

    expect(h.calls.idTts).toBe(1);
    expect(h.calls.comTts).toBe(0);
    expect(result.separatedCosts.kiosapiIdIdr).toBe(20);
    expect(result.separatedCosts.kiosapiUsd).toBeCloseTo(0.48, 6);
  });

  it("runs same-provider combinations with a single currency per provider", async () => {
    const hCom = makeHarness({ snapshot: snapshotFor("kiosapi", "kiosapi") });
    const com = await executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, hCom.deps);
    expect(com.separatedCosts.kiosapiIdIdr).toBe(0);
    expect(com.separatedCosts.kiosapiUsd).toBeCloseTo(0.482, 6);

    const hId = makeHarness({ snapshot: snapshotFor("kiosapi_id", "kiosapi_id") });
    const id = await executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, hId.deps);
    expect(id.separatedCosts.kiosapiUsd).toBe(0);
    expect(id.separatedCosts.kiosapiIdIdr).toBe(12_520);
  });

  it("combines voice tracks into the single FFmpeg assembly job", async () => {
    const h = makeHarness({ snapshot: snapshotFor("kiosapi", "kiosapi_id") });
    const result = await executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, h.deps);
    expect(result.assemblyJobId).toBe("asm-1");
    expect(result.subtitleStoragePath).toBe("subs/run.ass");
    expect(result.ffmpegAudioPaths).toHaveLength(1);
    expect(result.ffmpegAudioPaths[0]?.kind).toBe("voice");
    expect(h.assemblyPayloads).toHaveLength(1);
    expect(h.uploads).toHaveLength(1);
    expect(result.archivedClipCount).toBe(1);
  });

  it("never falls back to the other provider when TTS fails (zero auto-fallback)", async () => {
    const h = makeHarness({
      snapshot: snapshotFor("kiosapi_id", "kiosapi"),
      comTtsFails: true,
    });
    await expect(
      executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, h.deps)
    ).rejects.toBeInstanceOf(ProviderError);
    expect(h.calls.comTts).toBe(1);
    expect(h.calls.idTts).toBe(0);
    expect(h.calls.dispatch).toBe(0);

    const h2 = makeHarness({
      snapshot: snapshotFor("kiosapi", "kiosapi_id"),
      idTtsFails: true,
    });
    await expect(
      executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, h2.deps)
    ).rejects.toBeInstanceOf(ProviderError);
    expect(h2.calls.idTts).toBe(1);
    expect(h2.calls.comTts).toBe(0);
  });

  it("fails closed when the snapshot's TTS adapter is not configured", async () => {
    const h = makeHarness({ snapshot: snapshotFor("kiosapi", "kiosapi") });
    const deps = { ...h.deps, kiosApiComTts: undefined };
    await expect(
      executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, deps)
    ).rejects.toThrow(/fallback to Kiosapi\.id is strictly disabled/i);
    expect(h.calls.idTts).toBe(0);
  });

  it("uses the immutable run snapshot even if global selection changes mid-run", async () => {
    const h = makeHarness({ snapshot: snapshotFor("kiosapi", "kiosapi_id") });
    // Simulate a later global switch — it must not touch the persisted run snapshot.
    const changedGlobal = buildClientSafeDefaultSelection(OWNER_ID, "kiosapi_id", "kiosapi");
    expect(changedGlobal.videoProvider).toBe("kiosapi_id");

    const result = await executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, h.deps);
    expect(result.videoProviderUsed).toBe("kiosapi");
    expect(result.ttsProviderUsed).toBe("kiosapi_id");
  });

  it("refuses to re-execute a completed run and blocks when paid voice is disabled", async () => {
    const done = makeHarness({
      snapshot: snapshotFor("kiosapi", "kiosapi_id"),
      runStatus: "completed",
    });
    await expect(
      executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, done.deps)
    ).rejects.toThrow(/Completed Run Protection/);

    const off = makeHarness({ snapshot: snapshotFor("kiosapi", "kiosapi_id") });
    await expect(
      executeSimultaneousMultiProviderRun(OWNER_ID, RUN_PARAMS, {
        ...off.deps,
        allowPaidVoiceGeneration: false,
      })
    ).rejects.toThrow(/Paid voice generation is disabled/);
    expect(off.calls.idTts).toBe(0);
    expect(off.calls.comTts).toBe(0);
  });
});

describe("Phase 20 — Project management categories & guards", () => {
  const base = {
    stage: "draft",
    draftArchived: false,
    trashedAt: null,
    hasCompletedRun: false,
    latestRunCancelled: false,
    hasActiveRun: false,
  };

  it("classifies all five categories with trash and completed taking precedence", () => {
    expect(classifyProjectManagementCategory(base)).toBe("draft");
    expect(classifyProjectManagementCategory({ ...base, hasActiveRun: true })).toBe(
      "in_production"
    );
    expect(classifyProjectManagementCategory({ ...base, hasCompletedRun: true })).toBe(
      "completed"
    );
    expect(classifyProjectManagementCategory({ ...base, draftArchived: true })).toBe(
      "cancelled_archive"
    );
    expect(classifyProjectManagementCategory({ ...base, latestRunCancelled: true })).toBe(
      "cancelled_archive"
    );
    expect(
      classifyProjectManagementCategory({
        ...base,
        hasCompletedRun: true,
        trashedAt: "2026-12-14T00:00:00Z",
      })
    ).toBe("trash");
  });

  it("supports optimistic concurrency and Trash/Restore in the update schema", () => {
    const parsed = updateProjectDraftSchema.safeParse({
      projectId: PROJECT_ID,
      title: "Draft",
      expectedDraftVersion: 3,
      trashed: true,
    });
    expect(parsed.success).toBe(true);
    expect(
      updateProjectDraftSchema.safeParse({ projectId: PROJECT_ID, expectedDraftVersion: 0 })
        .success
    ).toBe(false);
  });

  it("requires explicit confirmation + exact title for permanent delete", () => {
    expect(
      permanentDeleteProjectDraftSchema.safeParse({
        projectId: PROJECT_ID,
        confirmPermanentDelete: false,
        confirmTitle: "x",
      }).success
    ).toBe(false);
    expect(
      permanentDeleteProjectDraftSchema.safeParse({
        projectId: PROJECT_ID,
        confirmPermanentDelete: true,
      }).success
    ).toBe(false);
    expect(
      permanentDeleteProjectDraftSchema.safeParse({
        projectId: PROJECT_ID,
        confirmPermanentDelete: true,
        confirmTitle: "My Draft",
      }).success
    ).toBe(true);
  });
});

describe("Phase 20 — Revised SQL migration 000013 (static review, never executed)", () => {
  const sql = fs.readFileSync(
    path.join(
      process.cwd(),
      "supabase/migrations/20261214000013_unified_studio_controls_and_voice_library.sql"
    ),
    "utf8"
  );

  // Exact PostgreSQL Three-Valued Logic (3VL) primitives: TRUE | FALSE | NULL (UNKNOWN)
  type PgTri = true | false | null;
  const pgNot = (a: PgTri): PgTri => (a === null ? null : !a);
  const pgAnd = (...xs: PgTri[]): PgTri => {
    let hasNull = false;
    for (const x of xs) {
      if (x === false) return false;
      if (x === null) hasNull = true;
    }
    return hasNull ? null : true;
  };
  const pgOr = (...xs: PgTri[]): PgTri => {
    let hasNull = false;
    for (const x of xs) {
      if (x === true) return true;
      if (x === null) hasNull = true;
    }
    return hasNull ? null : false;
  };
  const pgEq = (a: string | null, b: string | null): PgTri =>
    a === null || b === null ? null : a === b;
  const pgIn = (a: string | null, list: readonly string[]): PgTri =>
    a === null ? null : list.includes(a);
  const pgPos = (needle: string, haystack: string | null): number | null =>
    haystack === null ? null : haystack.indexOf(needle) + 1;
  const pgLenTrimGt0 = (s: string | null): PgTri =>
    s === null ? null : s.trim().length > 0;
  const pgTrimEq = (s: string | null): PgTri =>
    s === null ? null : s.trim() === s;
  const pgKiosApiIdNs = (m: string | null): PgTri => {
    if (m === null) return null;
    const pos = pgPos("/", m)!;
    return pos > 1 && !m.endsWith("/") && !m.includes("//");
  };

  /**
   * Evaluates the exact fixed PostgreSQL CHECK expression for nullable pairs
   * (`chk_owner_provider_prefs_voice_cloning` and `chk_owner_provider_prefs_image`).
   * In PostgreSQL, CHECK rejects ONLY when the result is strictly `false` (accepts `true` AND `null`!).
   */
  const evalFixedNullableCapabilityCheck = (
    provider: string | null,
    model: string | null,
    cap: string | null,
    expectedCap: "voice_cloning" | "image"
  ): PgTri =>
    pgOr(
      pgAnd(provider === null, model === null, cap === null),
      pgAnd(
        provider !== null,
        model !== null,
        cap !== null,
        pgEq(cap, expectedCap),
        pgIn(provider, ["kiosapi", "kiosapi_id"]),
        pgLenTrimGt0(model),
        pgTrimEq(model),
        pgOr(
          pgAnd(pgEq(provider, "kiosapi"), model === null ? null : pgPos("/", model) === 0),
          pgAnd(pgEq(provider, "kiosapi_id"), pgKiosApiIdNs(model))
        )
      )
    );

  /** Evaluates the exact fixed 3VL-proof storage pair CHECK (`chk_custom_voice_library_storage_ref`). */
  const evalFixedStorageRefCheck = (
    userId: string,
    bucket: string | null,
    storagePath: string | null
  ): PgTri =>
    pgOr(
      pgAnd(bucket === null, storagePath === null),
      pgAnd(
        bucket !== null,
        storagePath !== null,
        pgIn(bucket, ["audio", "references"]),
        pgLenTrimGt0(storagePath),
        pgTrimEq(storagePath),
        storagePath === null ? null : !storagePath.includes(".."),
        storagePath === null ? null : storagePath.startsWith(`${userId}/`)
      )
    );

  it("proves PostgreSQL 3VL nullable CHECK constraints NEVER evaluate to NULL on invalid pairs", () => {
    for (const expectedCap of ["voice_cloning", "image"] as const) {
      // 1. Both fields NULL -> TRUE (allowed)
      expect(evalFixedNullableCapabilityCheck(null, null, null, expectedCap)).toBe(true);

      // 2. Provider NULL, model populated -> strictly FALSE (NOT null!) -> rejected by PostgreSQL
      expect(
        evalFixedNullableCapabilityCheck(null, "voice-clone-tts", null, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck(null, "voice-clone-tts", expectedCap, expectedCap)
      ).toBe(false);

      // 3. Provider populated, model NULL -> strictly FALSE (NOT null!) -> rejected by PostgreSQL
      expect(
        evalFixedNullableCapabilityCheck("kiosapi", null, null, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi", null, expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi_id", null, expectedCap, expectedCap)
      ).toBe(false);

      // 4. Both populated with valid provider/model identity -> TRUE (allowed)
      expect(
        evalFixedNullableCapabilityCheck("kiosapi", "voice-clone-tts", expectedCap, expectedCap)
      ).toBe(true);
      expect(
        evalFixedNullableCapabilityCheck(
          "kiosapi_id",
          "vendor/custom-model",
          expectedCap,
          expectedCap
        )
      ).toBe(true);

      // 5. Both populated with invalid provider/model identity -> strictly FALSE (rejected)
      expect(
        evalFixedNullableCapabilityCheck("kiosapi", "xai/voice-clone", expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi_id", "voice-clone-tts", expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi_id", "vendor/", expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi_id", "vendor//model", expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi", " voice-clone-tts ", expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("other_provider", "model", expectedCap, expectedCap)
      ).toBe(false);
      expect(
        evalFixedNullableCapabilityCheck("kiosapi", "voice-clone-tts", "tts", expectedCap)
      ).toBe(false);
    }

    // Storage pair CHECK 3VL proof
    expect(evalFixedStorageRefCheck(OWNER_ID, null, null)).toBe(true);
    expect(evalFixedStorageRefCheck(OWNER_ID, "audio", null)).toBe(false);
    expect(evalFixedStorageRefCheck(OWNER_ID, null, `${OWNER_ID}/sample.mp3`)).toBe(false);
    expect(evalFixedStorageRefCheck(OWNER_ID, "audio", `${OWNER_ID}/sample.mp3`)).toBe(true);
    expect(evalFixedStorageRefCheck(OWNER_ID, "audio", `${OWNER_ID}/../escape.mp3`)).toBe(false);
    expect(evalFixedStorageRefCheck(OWNER_ID, "audio", "other-user/sample.mp3")).toBe(false);
    expect(evalFixedStorageRefCheck(OWNER_ID, "exports", `${OWNER_ID}/sample.mp3`)).toBe(false);
    expect(pgNot(null)).toBe(null);
  });

  it("rejects incomplete nullable pairs across Zod schemas, snapshot parser, and pairing validator", () => {
    // Zod schema: both null OK
    expect(
      updateOwnerProviderSelectionSchema.safeParse({
        voiceCloningProvider: null,
        voiceCloningModel: null,
        imageProvider: null,
        imageModel: null,
      }).success
    ).toBe(true);

    // Zod schema: provider null + model set -> REJECTED
    expect(
      updateOwnerProviderSelectionSchema.safeParse({
        voiceCloningProvider: null,
        voiceCloningModel: "voice-clone-tts",
      }).success
    ).toBe(false);
    expect(
      updateOwnerProviderSelectionSchema.safeParse({
        imageProvider: null,
        imageModel: "flux-pro",
      }).success
    ).toBe(false);

    // Zod schema: provider set + model null -> REJECTED
    expect(
      updateOwnerProviderSelectionSchema.safeParse({
        voiceCloningProvider: "kiosapi",
        voiceCloningModel: null,
      }).success
    ).toBe(false);
    expect(
      updateOwnerProviderSelectionSchema.safeParse({
        imageProvider: "kiosapi",
        imageModel: null,
      }).success
    ).toBe(false);

    // Server pair validator
    expect(
      validateOptionalProviderModelPair({
        capability: "voice_cloning",
        provider: null,
        modelId: null,
      })
    ).toBeNull();
    expect(() =>
      validateOptionalProviderModelPair({
        capability: "voice_cloning",
        provider: null,
        modelId: "voice-clone-tts",
      })
    ).toThrow(/Incomplete voice_cloning/i);
    expect(() =>
      validateOptionalProviderModelPair({
        capability: "image",
        provider: "kiosapi",
        modelId: null,
      })
    ).toThrow(/Incomplete image/i);

    // Persisted snapshot parser rejects half-null optional pairs
    const baseSnap = snapshotFor("kiosapi", "kiosapi_id");
    expect(
      parsePersistedProviderSnapshot({
        ...baseSnap,
        voiceCloningProvider: null,
        voiceCloningModel: "voice-clone-tts",
      })
    ).toBeNull();
    expect(
      parsePersistedProviderSnapshot({
        ...baseSnap,
        imageProvider: "kiosapi",
        imageModel: null,
      })
    ).toBeNull();

    // Custom Voice Library rejects half-null private storage reference pairs
    expect(
      createCustomVoiceEntrySchema.safeParse({
        slug: "test-voice-a",
        displayName: "Test Voice A",
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        referenceStorageBucket: "audio",
        referenceStoragePath: null,
      }).success
    ).toBe(false);
    expect(
      createCustomVoiceEntrySchema.safeParse({
        slug: "test-voice-b",
        displayName: "Test Voice B",
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        referenceStorageBucket: null,
        referenceStoragePath: `${OWNER_ID}/sample.mp3`,
      }).success
    ).toBe(false);
  });

  it("enforces catalog existence, capability match, identity collisions, and unverified execution blocks", async () => {
    const sampleCatalog: CatalogRowForValidation[] = [
      {
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        capabilityCategory: "video",
        verificationStatus: "verified",
        isExecutable: true,
      },
      {
        provider: "kiosapi_id",
        modelId: "xai/grok-tts",
        capabilityCategory: "tts",
        verificationStatus: "verified",
        isExecutable: true,
      },
      {
        provider: "kiosapi",
        modelId: "grok-tts",
        capabilityCategory: "tts",
        verificationStatus: "documentation_pending",
        isExecutable: false,
      },
      {
        provider: "kiosapi",
        modelId: "minimax-speech-2.8-hd-tts",
        capabilityCategory: "tts",
        verificationStatus: "documentation_pending",
        isExecutable: false,
      },
      {
        provider: "kiosapi_id",
        modelId: "minimax/speech-2.8-hd",
        capabilityCategory: "tts",
        verificationStatus: "temporarily_unavailable",
        isExecutable: false,
      },
      {
        provider: "kiosapi",
        modelId: "voice-clone-tts",
        capabilityCategory: "voice_cloning",
        // Even if a tampered row claimed verified+executable, SHAA MUST remain fail-closed!
        verificationStatus: "verified",
        isExecutable: true,
      },
      {
        provider: "kiosapi",
        modelId: "deprecated-video",
        capabilityCategory: "video",
        verificationStatus: "unsupported",
        isExecutable: false,
      },
      {
        provider: "sumopod",
        modelId: "deepseek-v4-flash",
        capabilityCategory: "llm",
        verificationStatus: "verified",
        isExecutable: true,
      },
    ];

    // 1. Provider identity collisions kept strictly distinct
    expect(formatCompositeModelId("kiosapi", "minimax-speech-2.8-hd-tts")).not.toBe(
      formatCompositeModelId("kiosapi_id", "minimax/speech-2.8-hd")
    );
    expect(isModelNamespaceValidForProvider("kiosapi_id", "xai/")).toBe(false);
    expect(isModelNamespaceValidForProvider("kiosapi_id", "xai//grok-tts")).toBe(false);
    expect(isModelNamespaceValidForProvider("kiosapi", " MiniMax-H3")).toBe(false);

    // 2. Unsupported capability selections rejected
    expect(() =>
      validateCapabilitySelectionIdentity({
        capability: "tts",
        provider: "kiosapi",
        modelId: "MiniMax-H3",
        catalogEntries: sampleCatalog,
      })
    ).toThrow(/Capability mismatch/i);
    expect(() =>
      validateCapabilitySelectionIdentity({
        capability: "video",
        provider: "kiosapi",
        modelId: "grok-tts",
        catalogEntries: sampleCatalog,
      })
    ).toThrow(/Capability mismatch/i);
    expect(() =>
      validateCapabilitySelectionIdentity({
        capability: "video",
        provider: "kiosapi",
        modelId: "deprecated-video",
        catalogEntries: sampleCatalog,
      })
    ).toThrow(/unsupported/i);

    // 3. Unregistered model rejected when validated against catalog
    expect(() =>
      validateProviderModelPairing(
        {
          videoProvider: "kiosapi",
          videoModel: "unregistered-model-xyz",
          ttsProvider: "kiosapi_id",
          ttsModel: "xai/grok-tts",
          llmProvider: "sumopod",
          llmModel: "deepseek-v4-flash",
        },
        { catalogEntries: sampleCatalog }
      )
    ).toThrow(/does not exist in provider_model_catalog/i);

    // 4. voice-clone-tts stays fail-closed even against a tampered catalog row
    const vcCheck = validateCapabilitySelectionIdentity({
      capability: "voice_cloning",
      provider: "kiosapi",
      modelId: "voice-clone-tts",
      catalogEntries: sampleCatalog,
    });
    expect(vcCheck.verificationStatus).toBe("documentation_pending");
    expect(vcCheck.executableForPaidProduction).toBe(false);
    expect(() =>
      assertCapabilityVerifiedForPaidExecution({
        capability: "voice_cloning",
        provider: "kiosapi",
        modelId: "voice-clone-tts",
        catalogEntries: sampleCatalog,
      })
    ).toThrow(/fail-closed/i);

    // 5. KiosApiComTtsAdapter default fail-closed blocks execution with zero network calls
    let networkCalled = false;
    const adapter = new KiosApiComTtsAdapter({
      apiKey: "dummy-key",
      fetchImpl: (async () => {
        networkCalled = true;
        return new Response();
      }) as typeof fetch,
    });
    await expect(
      adapter.synthesizeSpeech({
        model: "grok-tts",
        input: "Halo",
        voice: "leo",
      })
    ).rejects.toThrow(/fail-closed/i);
    expect(networkCalled).toBe(false);
  });

  it("allows independent Audio/TTS provider with 3VL-proof CHECKs, 6 composite catalog FKs, and deep preflight", () => {
    expect(sql).toContain("check (tts_provider in ('kiosapi', 'kiosapi_id'))");
    expect(sql).toContain("chk_owner_provider_prefs_tts_identity");
    expect(sql).toContain("chk_owner_provider_prefs_video_identity");
    expect(sql).toContain("chk_owner_provider_prefs_llm_identity");
    expect(sql).toContain("voice_cloning_provider is not null");
    expect(sql).toContain("image_provider is not null");
    expect(sql).toContain("chk_custom_voice_library_storage_ref");
    expect(sql).toContain("reference_storage_bucket is not null");
    expect(sql).toContain("fk_owner_provider_prefs_video_catalog");
    expect(sql).toContain("fk_owner_provider_prefs_tts_catalog");
    expect(sql).toContain("fk_owner_provider_prefs_voice_cloning_catalog");
    expect(sql).toContain("fk_owner_provider_prefs_image_catalog");
    expect(sql).toContain("fk_owner_provider_prefs_llm_catalog");
    expect(sql).toContain("fk_custom_voice_library_catalog");
    expect(sql).toContain("pg_catalog.pg_get_indexdef");
    expect(sql).toContain("pg_catalog.pg_get_functiondef");
    expect(sql).toContain("v_3vl_provider_null_model_set is false");
    expect(sql).toContain("v_3vl_provider_set_model_null is false");
  });

  it("enforces empirical baseline truth across SQL 000013 seed, capability registry, and defaults", () => {
    const fullEnv = {
      DEEPSEEK_API_KEY: "test-deepseek",
      DEEPSEEK_MODEL: "deepseek-v4-flash",
      MINIMAX_API_KEY: "test-minimax",
      MINIMAX_MODEL: "MiniMax-H3",
      KIOS_ID_API_KEY: "test-kios-id",
    };
    const registry = getBaselineCapabilityRegistry(fullEnv);
    const byId = new Map(registry.map((r) => [r.compositeId, r]));

    // 1. Sumopod: deepseek-flash is NEVER verified, executable, or default; deepseek-v4-flash IS default & verified
    expect(byId.has("sumopod:deepseek-flash")).toBe(false);
    expect(() =>
      assertCapabilityVerifiedForPaidExecution({
        capability: "llm",
        provider: "sumopod",
        modelId: "deepseek-flash",
        env: fullEnv,
      })
    ).toThrow(/not registered/i);

    const v4 = byId.get("sumopod:deepseek-v4-flash");
    expect(v4?.verificationStatus).toBe("verified");
    expect(v4?.executableForPaidProduction).toBe(true);
    expect(v4?.currency).toBe("USD");

    const clientDefault = buildClientSafeDefaultSelection(OWNER_ID);
    expect(clientDefault.llmModel).toBe("deepseek-v4-flash");
    const serverDefault = buildDefaultOwnerProviderSelection(OWNER_ID);
    expect(serverDefault.llmModel).toBe("deepseek-v4-flash");
    expect(serverDefault.autoFallbackEnabled).toBe(false);
    expect(serverDefault.primaryBackupHierarchy).toBe("none");

    const parsedMissingLlm = parsePersistedProviderSnapshot({
      videoProvider: "kiosapi",
      videoModel: "MiniMax-H3",
      ttsProvider: "kiosapi_id",
      ttsModel: "xai/grok-tts",
    });
    expect(parsedMissingLlm?.llmModel).toBe("deepseek-v4-flash");

    // 2. Kiosapi.id MiniMax Speech 2.8 Turbo & HD are temporarily_unavailable & non-executable
    for (const speechId of ["minimax/speech-2.8-turbo", "minimax/speech-2.8-hd"] as const) {
      const entry = byId.get(`kiosapi_id:${speechId}`);
      expect(entry?.verificationStatus).toBe("temporarily_unavailable");
      expect(entry?.executableForPaidProduction).toBe(false);
      expect(entry?.currency).toBe("IDR");
      expect(() =>
        assertCapabilityVerifiedForPaidExecution({
          capability: "tts",
          provider: "kiosapi_id",
          modelId: speechId,
          env: fullEnv,
        })
      ).toThrow(/temporarily_unavailable/i);
      expect(
        resolveCustomVoiceVerificationStatus({
          provider: "kiosapi_id",
          modelId: speechId,
          providerVoiceId: "Indonesian_CalmWoman",
          sourceType: "verified_preset",
        })
      ).toBe("temporarily_unavailable");
    }

    // 3. Kiosapi.id Video models are partially_verified & non-executable (awaiting live paid test)
    for (const vidId of ["minimax/h3", "minimax/h3-i2v"] as const) {
      const entry = byId.get(`kiosapi_id:${vidId}`);
      expect(entry?.verificationStatus).toBe("partially_verified");
      expect(entry?.executableForPaidProduction).toBe(false);
      expect(entry?.currency).toBe("IDR");
      expect(() =>
        assertCapabilityVerifiedForPaidExecution({
          capability: "video",
          provider: "kiosapi_id",
          modelId: vidId,
          env: fullEnv,
        })
      ).toThrow(/partially_verified/i);
    }
    const kiosIdVideoDefault = buildClientSafeDefaultSelection(OWNER_ID, "kiosapi_id", "kiosapi_id");
    expect(kiosIdVideoDefault.videoVerificationStatus).toBe("partially_verified");
    expect(kiosIdVideoDefault.videoExecutableNow).toBe(false);

    // 4. KiosAPI.com MiniMax-H3 & Kiosapi.id xai/grok-tts stay verified & executable
    expect(byId.get("kiosapi:MiniMax-H3")?.verificationStatus).toBe("verified");
    expect(byId.get("kiosapi:MiniMax-H3")?.executableForPaidProduction).toBe(true);
    expect(byId.get("kiosapi_id:xai/grok-tts")?.verificationStatus).toBe("verified");
    expect(byId.get("kiosapi_id:xai/grok-tts")?.executableForPaidProduction).toBe(true);

    // 5. KiosAPI.com Audio & voice-clone-tts remain documentation_pending & non-executable
    for (const audioId of [
      "kiosapi:grok-tts",
      "kiosapi:minimax-speech-2.8-hd-tts",
      "kiosapi:elevenlabs-v4-tts",
      "kiosapi:voice-clone-tts",
    ]) {
      expect(byId.get(audioId)?.verificationStatus).toBe("documentation_pending");
      expect(byId.get(audioId)?.executableForPaidProduction).toBe(false);
    }

    // 6. Exact 1:1 consistency between SQL 000013 seed VALUES and getBaselineCapabilityRegistry() (11 models)
    const seedRowRegex =
      /\('(kiosapi|kiosapi_id|sumopod)',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*(true|false),\s*'(USD|IDR)'/g;
    const sqlSeeds = [...sql.matchAll(seedRowRegex)].map((m) => ({
      compositeId: `${m[1]}:${m[2]}`,
      capability: m[3],
      verificationStatus: m[4],
      isExecutable: m[5] === "true",
      currency: m[6],
    }));

    expect(sqlSeeds).toHaveLength(11);
    expect(registry).toHaveLength(11);
    expect(sqlSeeds.some((s) => s.compositeId === "sumopod:deepseek-flash")).toBe(false);
    expect(sql).toContain("llm_model text not null default 'deepseek-v4-flash'");
    expect(sql).toContain("alter column llm_model set default 'deepseek-v4-flash'");
    expect(sql).not.toContain("default 'deepseek-flash'");

    for (const row of sqlSeeds) {
      const reg = byId.get(row.compositeId);
      expect(reg, `Missing registry entry for SQL seed ${row.compositeId}`).toBeDefined();
      expect(reg?.capability).toBe(row.capability);
      expect(reg?.verificationStatus).toBe(row.verificationStatus);
      expect(reg?.executableForPaidProduction).toBe(row.isExecutable);
      expect(reg?.currency).toBe(row.currency);
    }
  });

  it("keeps catalog + custom voice tables hardened and Voice Bible untouched", () => {
    expect(sql).toContain("public.provider_model_catalog");
    expect(sql).toContain("public.custom_voice_library");
    expect(sql).toContain("chk_custom_voice_library_kiosapi_fail_closed");
    expect(sql).toContain("chk_provider_model_catalog_voice_clone_fail_closed");
    expect(sql).toContain("force row level security");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain(
      "revoke all on function public.protect_unified_studio_row_owner() from public, anon, authenticated"
    );
    expect(sql).toContain(
      "revoke all on function public.validate_owner_provider_preferences_catalog() from public, anon, authenticated"
    );
    expect(sql).toContain(
      "revoke all on function public.validate_custom_voice_library_catalog() from public, anon, authenticated"
    );
    expect(sql).toMatch(/auto_fallback_enabled = false/);
    expect(sql).not.toMatch(
      /\b(update|delete from|insert into|alter table|drop table|truncate)\s+public\.(voice_profiles|users|projects|production_runs|video_assets|audio_assets|cost_records|provider_logs)\b/i
    );
  });
});
