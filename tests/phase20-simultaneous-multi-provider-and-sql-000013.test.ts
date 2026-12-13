import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { executeSimultaneousMultiProviderRun } from "@/lib/production/multi-provider-orchestrator";
import {
  assertCapabilityVerifiedForPaidExecution,
  formatCompositeModelId,
  isModelNamespaceValidForProvider,
  validateCapabilitySelectionIdentity,
} from "@/lib/providers/capability-registry";
import { ProviderError } from "@/lib/providers/errors";
import { validateProviderModelPairing } from "@/lib/providers/owner-selection-repository";
import {
  buildClientSafeDefaultSelection,
  parsePersistedProviderSnapshot,
  toImmutableProjectProviderSnapshot,
  type ProjectProviderSnapshot,
  type TtsProviderId,
} from "@/lib/providers/owner-selection-types";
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

  it("allows independent Audio/TTS provider with namespace identity checks", () => {
    expect(sql).toContain("check (tts_provider in ('kiosapi', 'kiosapi_id'))");
    expect(sql).toContain("chk_owner_provider_prefs_tts_identity");
    expect(sql).toContain("chk_owner_provider_prefs_video_identity");
    expect(sql).toContain("tts_provider = 'kiosapi' and position('/' in tts_model) = 0");
    expect(sql).toContain("tts_provider = 'kiosapi_id' and position('/' in tts_model) > 1");
  });

  it("keeps catalog + custom voice tables hardened and Voice Bible untouched", () => {
    expect(sql).toContain("public.provider_model_catalog");
    expect(sql).toContain("public.custom_voice_library");
    expect(sql).toContain("chk_custom_voice_library_kiosapi_fail_closed");
    expect(sql).toContain("force row level security");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toMatch(/auto_fallback_enabled = false/);
    expect(sql).not.toMatch(/\b(update|delete from|insert into|alter table|drop table|truncate)\s+public\.voice_profiles/i);
  });
});
