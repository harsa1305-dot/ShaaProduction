import { describe, expect, it, vi } from "vitest";
import {
  brainScriptDraftSchema,
  buildIntelligentDurationPlan,
  parseDurationTextToSeconds,
  parseProductionDurationAndQuantityIntent,
  reconcileSceneDurationsToTarget,
  validateScriptQualityBeforeStoryboard,
} from "@/lib/brain";
import {
  SupabaseProductionStorage,
  type StorageRemoveResult,
} from "@/lib/production/storage-service";
import type { ProductionStorageBucket } from "@/lib/production/types";
import { ProviderError } from "@/lib/providers/errors";
import { buildFinalVideoLibraryItems } from "@/lib/studio/final-video-library";
import {
  emptyOwnerTrash,
  emptyTrashSchema,
  permanentlyDeleteTrashedSeries,
  permanentlyDeleteTrashedVideo,
  previewOwnerTrashDeletion,
  trashDeleteActionSchema,
  type TrashPermanentDeleteDeps,
} from "@/lib/studio/trash-permanent-delete";
import { validateAssembledOutputDuration } from "@/lib/worker/compositing-engine";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_OWNER_ID = "22222222-2222-4222-8222-222222222222";

// ============================================================================
// In-Memory Mock Supabase Admin + Storage Harness (ZERO live DB/Storage touched!)
// Simulates PostgreSQL Completed Run Protection (`trg_production_runs_protect`)!
// ============================================================================

interface MockDbState {
  series: Array<Record<string, unknown>>;
  episodes: Array<Record<string, unknown>>;
  projects: Array<Record<string, unknown>>;
  production_runs: Array<Record<string, unknown>>;
  production_jobs: Array<Record<string, unknown>>;
  video_assets: Array<Record<string, unknown>>;
  audio_assets: Array<Record<string, unknown>>;
  subtitles: Array<Record<string, unknown>>;
  cost_records: Array<Record<string, unknown>>;
  failNextDeleteTable?: string | null;
}

function createMockTrashHarness(initialDb: MockDbState, initialStorageKeys: string[]) {
  const db: MockDbState = {
    series: initialDb.series.map((r) => structuredClone(r)),
    episodes: initialDb.episodes.map((r) => structuredClone(r)),
    projects: initialDb.projects.map((r) => structuredClone(r)),
    production_runs: initialDb.production_runs.map((r) => structuredClone(r)),
    production_jobs: initialDb.production_jobs.map((r) => structuredClone(r)),
    video_assets: initialDb.video_assets.map((r) => structuredClone(r)),
    audio_assets: initialDb.audio_assets.map((r) => structuredClone(r)),
    subtitles: initialDb.subtitles.map((r) => structuredClone(r)),
    cost_records: initialDb.cost_records.map((r) => structuredClone(r)),
    failNextDeleteTable: initialDb.failNextDeleteTable ?? null,
  };

  const storageFiles = new Set<string>(initialStorageKeys);
  const storageRemoveCalls: Array<{ bucket: ProductionStorageBucket; paths: string[] }> = [];
  let failStorageBucket: ProductionStorageBucket | null = null;

  function makeQuery(table: keyof Omit<MockDbState, "failNextDeleteTable">) {
    let op: "select" | "update" | "delete" = "select";
    let updatePatch: Record<string, unknown> | null = null;
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let limitCount: number | null = null;

    const execute = async (singleMode: "many" | "maybeSingle") => {
      const rows = db[table];
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;

      if (op === "select") {
        if (singleMode === "maybeSingle") {
          return { data: sliced[0] ? structuredClone(sliced[0]) : null, error: null };
        }
        return { data: sliced.map((r) => structuredClone(r)), error: null };
      }

      if (op === "update" && updatePatch) {
        for (const r of matched) {
          Object.assign(r, structuredClone(updatePatch));
        }
        return {
          data: singleMode === "maybeSingle" ? (matched[0] ? structuredClone(matched[0]) : null) : matched,
          error: null,
        };
      }

      if (op === "delete") {
        if (db.failNextDeleteTable === table) {
          db.failNextDeleteTable = null;
          return { data: null, error: { message: `Simulated DB error deleting from ${table}` } };
        }

        // Simulate real PostgreSQL `trg_production_runs_protect` on `ON DELETE SET NULL`!
        if (table === "video_assets") {
          for (const va of matched) {
            const vaId = String(va.id ?? "");
            const blockingRun = db.production_runs.find(
              (run) =>
                run.status === "completed" && String(run.final_video_asset_id ?? "") === vaId
            );
            if (blockingRun) {
              return {
                data: null,
                error: {
                  message: `Completed Run Protection: final_video_asset_id on completed production_runs row (id=${blockingRun.id}) cannot be altered.`,
                },
              };
            }
            // Teaser ON DELETE SET NULL is allowed by trigger
            for (const run of db.production_runs) {
              if (String(run.teaser_video_asset_id ?? "") === vaId) {
                run.teaser_video_asset_id = null;
              }
            }
          }
        }

        // Simulate ON DELETE SET NULL on cost_records when deleting production_runs / projects (cost_records PRESERVED!)
        if (table === "production_runs") {
          const deletedIds = new Set(matched.map((r) => String(r.id ?? "")));
          for (const cr of db.cost_records) {
            if (deletedIds.has(String(cr.production_run_id ?? ""))) {
              cr.production_run_id = null;
            }
          }
        }
        if (table === "projects") {
          const deletedIds = new Set(matched.map((r) => String(r.id ?? "")));
          for (const cr of db.cost_records) {
            if (deletedIds.has(String(cr.project_id ?? ""))) {
              cr.project_id = null;
            }
          }
        }

        const toRemove = new Set(matched);
        db[table] = rows.filter((r) => !toRemove.has(r));
        return { data: matched, error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select: () => builder,
      update: (patch: Record<string, unknown>) => {
        op = "update";
        updatePatch = patch;
        return builder;
      },
      delete: () => {
        op = "delete";
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      neq: (col: string, val: unknown) => {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      in: (col: string, vals: unknown[]) => {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      maybeSingle: () => execute("maybeSingle"),
      then: (
        onFulfilled?: (val: { data: unknown; error: { message: string } | null }) => unknown,
        onRejected?: (err: unknown) => unknown
      ) => execute("many").then(onFulfilled, onRejected),
    };

    return builder;
  }

  const admin = {
    from: (table: keyof Omit<MockDbState, "failNextDeleteTable">) => makeQuery(table),
  } as unknown as NonNullable<TrashPermanentDeleteDeps["admin"]>;

  const storage: NonNullable<TrashPermanentDeleteDeps["storage"]> = {
    async removeObjects({ bucket, paths }): Promise<StorageRemoveResult> {
      storageRemoveCalls.push({ bucket, paths: [...paths] });
      if (bucket === "mascots" || bucket === "references") {
        throw new ProviderError({
          provider: "supabase",
          code: "VALIDATION_ERROR",
          retryable: false,
          message: `Protected bucket '${bucket}' cannot be deleted.`,
        });
      }
      if (failStorageBucket === bucket) {
        throw new ProviderError({
          provider: "supabase",
          code: "UNKNOWN_ERROR",
          retryable: true,
          message: `Simulated Storage transient outage on bucket '${bucket}'.`,
        });
      }
      const deletedPaths: string[] = [];
      const alreadyMissingPaths: string[] = [];
      for (const p of paths) {
        const key = `${bucket}/${p}`;
        if (storageFiles.has(key)) {
          storageFiles.delete(key);
          deletedPaths.push(p);
        } else {
          alreadyMissingPaths.push(p);
        }
      }
      return { bucket, deletedPaths, alreadyMissingPaths };
    },
  };

  return {
    db,
    storageFiles,
    storageRemoveCalls,
    setFailStorageBucket: (b: ProductionStorageBucket | null) => {
      failStorageBucket = b;
    },
    deps: { admin, storage } satisfies TrashPermanentDeleteDeps,
  };
}

// ============================================================================
// PART A — CREATIVE DURATION & QUANTITY INTELLIGENCE TESTS
// ============================================================================

describe("Phase 26A — Production Quantity & Duration Intent Parser", () => {
  it("parses 30s single video request as strictly 1 final video of 30s", () => {
    const intent = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Buat video anime 30 detik tentang Neoz dan Yuji berteduh saat hujan senja.",
      targetDurationSeconds: 30,
      contentType: "entertainment",
    });
    expect(intent.outputMode).toBe("single_video");
    expect(intent.requestedVideoCount).toBe(1);
    expect(intent.requestedEpisodeCount).toBe(1);
    expect(intent.requestedDurationSeconds).toBe(30);
    expect(intent.targetTotalDurationSeconds).toBe(30);
    expect(intent.creativeScaleProfile).toBe("short_30s");
    expect(intent.providerCompatibility.needsMultiClipAssembly).toBe(true);
    expect(intent.providerCompatibility.estimatedClipCountPerVideo).toBe(5);
  });

  it("parses 60s request as 1 video of 60s and 3-minute request as 1 video of 180s (NEVER 3x60s or series!)", () => {
    const intent60 = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Buat video 60 detik membahas misteri jam kuno.",
      contentType: "informational",
    });
    expect(intent60.outputMode).toBe("single_video");
    expect(intent60.requestedVideoCount).toBe(1);
    expect(intent60.requestedDurationSeconds).toBe(60);

    const intent3m = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Buat cerita anime 3 menit tentang pertemuan Vara dan Yuji di perpustakaan tua.",
      contentType: "entertainment",
    });
    expect(intent3m.outputMode).toBe("single_video");
    expect(intent3m.requestedVideoCount).toBe(1);
    expect(intent3m.requestedEpisodeCount).toBe(1);
    expect(intent3m.requestedDurationSeconds).toBe(180);
    expect(intent3m.explicitSeriesRequested).toBe(false);
    expect(intent3m.creativeScaleProfile).toBe("mid_180s");
  });

  it("parses explicit multi-video and explicit multi-episode series requests accurately", () => {
    const multiVid = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Buat 3 video masing-masing 30 detik tentang tips fokus belajar.",
      targetDurationSeconds: 30,
      contentType: "informational",
    });
    expect(multiVid.outputMode).toBe("multi_video");
    expect(multiVid.requestedVideoCount).toBe(3);
    expect(multiVid.requestedDurationSeconds).toBe(30);
    expect(multiVid.targetTotalDurationSeconds).toBe(90);
    expect(multiVid.explicitQuantityRequested).toBe(true);
    expect(multiVid.explicitSeriesRequested).toBe(false);

    const seriesIntent = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Buat serial 5 episode masing-masing 30 detik tentang perjalanan Neoz.",
      targetDurationSeconds: 30,
      contentType: "entertainment",
    });
    expect(seriesIntent.outputMode).toBe("series_episodes");
    expect(seriesIntent.requestedEpisodeCount).toBe(5);
    expect(seriesIntent.requestedVideoCount).toBe(5);
    expect(seriesIntent.requestedEpisodeDurationSeconds).toBe(30);
    expect(seriesIntent.explicitSeriesRequested).toBe(true);
  });

  it("defaults strictly to 1 final video when quantity is unspecified and NEVER confuses scene count with video count", () => {
    const unspecified = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Kisah hangat Vara menyeduh teh sore hari di beranda.",
      targetDurationSeconds: 30,
    });
    expect(unspecified.requestedVideoCount).toBe(1);
    expect(unspecified.outputMode).toBe("single_video");

    const withScenes = parseProductionDurationAndQuantityIntent({
      ideaPrompt: "Buat satu cerita anime 30 detik dengan 8 adegan sinematik.",
      targetDurationSeconds: 30,
    });
    expect(withScenes.requestedVideoCount).toBe(1);
    expect(withScenes.outputMode).toBe("single_video");
    expect(withScenes.requestedSceneCountHint).toBe(8);
  });

  it("parses Indonesian and English duration expressions cleanly", () => {
    expect(parseDurationTextToSeconds("15 detik")).toBe(15);
    expect(parseDurationTextToSeconds("1 menit 30 detik")).toBe(90);
    expect(parseDurationTextToSeconds("5 minutes")).toBe(300);
    expect(parseDurationTextToSeconds("2m 15s")).toBe(135);
    expect(parseDurationTextToSeconds("Buat 3 video tanpa durasi")).toBeNull();
  });

  it("reconciles scene durations across ALL scenes (not only last scene) to exact target total", () => {
    const bloated = [
      { sceneNumber: 1, durationSeconds: 10 },
      { sceneNumber: 2, durationSeconds: 10 },
      { sceneNumber: 3, durationSeconds: 10 },
      { sceneNumber: 4, durationSeconds: 10 },
      { sceneNumber: 5, durationSeconds: 10 },
    ];
    const res = reconcileSceneDurationsToTarget(bloated, 30);
    expect(res.matchedExactly).toBe(true);
    expect(res.totalDurationSeconds).toBe(30);
    expect(res.deltaSeconds).toBe(0);
    expect(res.scenes.every((s) => s.durationSeconds >= 4 && s.durationSeconds <= 12)).toBe(true);
  });
});

describe("Phase 26B — Visual-Only Scenes, Dialogue Intelligence & Duration Plan Integration", () => {
  it("exposes outputIntent, dynamic recommendedSceneRange, and visual-only permission in IntelligentDurationPlan", () => {
    const plan = buildIntelligentDurationPlan({
      targetDurationSeconds: 30,
      language: "id",
      contentType: "entertainment",
      ideaPrompt: "Vara menemukan surat lama di jendela hujan.",
    });
    expect(plan.outputIntent.requestedVideoCount).toBe(1);
    expect(plan.allowVisualOnlyScenes).toBe(true);
    expect(plan.recommendedSceneRange).toEqual([3, 5]);
    expect(plan.durationPromptDirectives.some((d) => d.includes("OUTPUT QUANTITY CONTRACT"))).toBe(
      true
    );
  });

  it("accepts intentional visual-only scenes (0 spoken lines) in brainScriptDraftSchema and pre-storyboard validator", () => {
    const draft = brainScriptDraftSchema.parse({
      scenes: [
        {
          sceneNumber: 1,
          title: "Hujan di Jendela Perpustakaan",
          section: "hook",
          allocatedSeconds: 6,
          beatObjective:
            "Silent atmospheric opening showing Vara discovering a folded violet letter on the rain-streaked windowsill.",
          dialogueLines: [],
        },
        {
          sceneNumber: 2,
          title: "Suara Langkah Neoz",
          section: "main_body",
          allocatedSeconds: 12,
          beatObjective: "Neoz enters quietly and notices the antique wax seal on the violet letter.",
          dialogueLines: [
            {
              id: "d-2-1",
              speakerSlug: "neoz",
              speakerName: "Neoz",
              text: "Segel lilin ungu itu... surat ini sudah disimpan bertahun-tahun di perpustakaan tua.",
              emotion: "calm",
              pauseBeforeMs: 300,
              pauseAfterMs: 400,
            },
            {
              id: "d-2-2",
              speakerSlug: "vara",
              speakerName: "Vara",
              text: "Benar, Neoz. Pesan kecil dari masa lalu ini masih membawa kehangatan sampai hari ini.",
              emotion: "warm",
              pauseBeforeMs: 250,
              pauseAfterMs: 350,
            },
          ],
        },
        {
          sceneNumber: 3,
          title: "Senyum Hangat di Akhir Hujan",
          section: "closing",
          allocatedSeconds: 12,
          beatObjective:
            "Vara folds the violet letter carefully as golden evening light breaks through the rain.",
          dialogueLines: [
            {
              id: "d-3-1",
              speakerSlug: "vara",
              speakerName: "Vara",
              text: "Kadang surat lama di perpustakaan tua cukup untuk mengingatkan siapa yang selalu menjaga kita.",
              emotion: "gentle",
              pauseBeforeMs: 200,
              pauseAfterMs: 500,
            },
          ],
        },
      ],
    });

    expect(draft.scenes[0]!.dialogueLines).toHaveLength(0);

    const validation = validateScriptQualityBeforeStoryboard({
      topicTitle: "Surat Lama di Perpustakaan Tua",
      ideaPrompt: "Vara menemukan surat lama bersegel ungu di jendela hujan.",
      coreThesis: "Surat lama di perpustakaan tua menyimpan kehangatan kenangan masa lalu.",
      keyTakeaways: ["Surat bersegel ungu di perpustakaan tua membawa kehangatan kenangan."],
      conclusionSummary: "Kehangatan kenangan surat lama tetap hidup sampai hari ini.",
      targetDurationSeconds: 30,
      language: "id",
      contentType: "entertainment",
      scenes: draft.scenes,
    });

    expect(validation.checks.hookQuality.passed).toBe(true);
    expect(validation.checks.sentenceValueDensity.passed).toBe(true);
    expect(validation.passed).toBe(true);
  });
});

// ============================================================================
// PART B — FFMPEG DURATION VALIDATION & VIDEO LIBRARY ANTI-DUPLICATE TESTS
// ============================================================================

describe("Phase 26C — End-to-End Duration Validation & Anti-Duplicate Final Video Library", () => {
  it("validates assembled FFmpeg output duration strictly (passes exact 30s, rejects incomplete clips or severe truncation)", () => {
    const ok = validateAssembledOutputDuration({
      requestedDurationSeconds: 30,
      plannedDurationSeconds: 30,
      actualDurationSeconds: 29.8,
      expectedClipCount: 5,
      assembledClipCount: 5,
      requestedVideoCount: 1,
    });
    expect(ok.passed).toBe(true);
    expect(ok.withinOneSecond).toBe(true);
    expect(ok.actualFinalVideoCount).toBe(1);

    const missingClip = validateAssembledOutputDuration({
      requestedDurationSeconds: 30,
      plannedDurationSeconds: 30,
      actualDurationSeconds: 24,
      expectedClipCount: 5,
      assembledClipCount: 4,
    });
    expect(missingClip.passed).toBe(false);
    expect(missingClip.issues.some((i) => i.includes("Incomplete clip assembly"))).toBe(true);

    const truncated = validateAssembledOutputDuration({
      requestedDurationSeconds: 30,
      plannedDurationSeconds: 30,
      actualDurationSeconds: 16,
      expectedClipCount: 5,
      assembledClipCount: 5,
    });
    expect(truncated.passed).toBe(false);
    expect(truncated.issues.some((i) => i.includes("severely truncated"))).toBe(true);
  });

  it("deduplicates repeated completed runs of the SAME 30s project into 1 active Final Video, excludes raw_clip, and preserves ALL Trashed items", () => {
    const projId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const assetV1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    const assetV2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
    const assetTrashed = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
    const rawClipId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";

    const items = buildFinalVideoLibraryItems({
      runs: [
        {
          id: "run-1",
          project_id: projId,
          episode_id: null,
          title: "Senja di Stasiun",
          status: "completed",
          final_video_asset_id: assetV1,
          teaser_video_asset_id: null,
          completed_at: "2026-12-16T10:00:00.000Z",
          created_at: "2026-12-16T09:50:00.000Z",
        },
        {
          id: "run-2",
          project_id: projId,
          episode_id: null,
          title: "Senja di Stasiun",
          status: "completed",
          final_video_asset_id: assetV2,
          teaser_video_asset_id: null,
          completed_at: "2026-12-16T11:00:00.000Z",
          created_at: "2026-12-16T10:50:00.000Z",
        },
        {
          id: "run-trashed",
          project_id: projId,
          episode_id: null,
          title: "Senja di Stasiun (Old Draft)",
          status: "completed",
          final_video_asset_id: assetTrashed,
          teaser_video_asset_id: null,
          completed_at: "2026-12-16T08:00:00.000Z",
          created_at: "2026-12-16T07:50:00.000Z",
        },
      ],
      assets: [
        {
          id: assetV1,
          project_id: projId,
          episode_id: null,
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: `${OWNER_ID}/runs/run-1/episode-1080p-24fps.mp4`,
          native_resolution: "768P",
          export_resolution: "1080p",
          resolution_disclosure: "",
          aspect_ratio: "16:9",
          fps: 24,
          duration_seconds: 30,
          file_size_bytes: 5_000_000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-16T10:00:00.000Z",
          created_at: "2026-12-16T10:00:00.000Z",
        },
        {
          id: assetV2,
          project_id: projId,
          episode_id: null,
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: `${OWNER_ID}/runs/run-2/episode-1080p-24fps.mp4`,
          native_resolution: "768P",
          export_resolution: "1080p",
          resolution_disclosure: "",
          aspect_ratio: "16:9",
          fps: 24,
          duration_seconds: 30,
          file_size_bytes: 5_200_000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-16T11:00:00.000Z",
          created_at: "2026-12-16T11:00:00.000Z",
        },
        {
          id: assetTrashed,
          project_id: projId,
          episode_id: null,
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: `${OWNER_ID}/runs/run-trashed/episode-1080p-24fps.mp4`,
          native_resolution: "768P",
          export_resolution: "1080p",
          resolution_disclosure: "",
          aspect_ratio: "16:9",
          fps: 24,
          duration_seconds: 30,
          file_size_bytes: 4_800_000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-16T08:00:00.000Z",
          created_at: "2026-12-16T08:00:00.000Z",
        },
        {
          id: rawClipId,
          project_id: projId,
          episode_id: null,
          asset_type: "raw_clip",
          storage_bucket: "clips",
          storage_path: `${OWNER_ID}/runs/run-2/clip-001.mp4`,
          native_resolution: "768P",
          export_resolution: "720p",
          resolution_disclosure: "",
          aspect_ratio: "16:9",
          fps: 24,
          duration_seconds: 6,
          file_size_bytes: 1_000_000,
          has_native_audio: true,
          branding_applied: false,
          archived_at: "2026-12-16T10:55:00.000Z",
          created_at: "2026-12-16T10:55:00.000Z",
        },
      ],
      projects: [
        {
          id: projId,
          series_id: null,
          title: "Senja di Stasiun",
          packaging: {
            trashedVideoAssets: {
              [assetTrashed]: { trashedAt: "2026-12-16T12:00:00.000Z" },
            },
          },
        },
      ],
      episodes: [],
      series: [],
      includeTrashed: true,
    });

    const active = items.filter((i) => !i.trashedAt);
    const trashed = items.filter((i) => Boolean(i.trashedAt));

    // Only ONE active final video (newest run-2 wins!), zero raw_clip leakage!
    expect(active).toHaveLength(1);
    expect(active[0]!.videoAssetId).toBe(assetV2);
    // Trashed item remains visible in Trash!
    expect(trashed).toHaveLength(1);
    expect(trashed[0]!.videoAssetId).toBe(assetTrashed);
  });
});

// ============================================================================
// PART C — SAFE PERMANENT DELETE & EMPTY TRASH TESTS (100% MOCKED, $0.00!)
// ============================================================================

describe("Phase 26D — Safe Permanent Delete (Individual Video)", () => {
  const projId = "aaaaaaaa-0001-4000-8000-000000000001";
  const otherProjId = "aaaaaaaa-0002-4000-8000-000000000002";
  const trashedVideoId = "bbbbbbbb-0001-4000-8000-000000000001";
  const activeVideoId = "bbbbbbbb-0002-4000-8000-000000000002";
  const sharedVideoId = "bbbbbbbb-0003-4000-8000-000000000003";
  const runId = "cccccccc-0001-4000-8000-000000000001";

  function buildFixture() {
    return createMockTrashHarness(
      {
        series: [],
        episodes: [],
        projects: [
          {
            id: projId,
            user_id: OWNER_ID,
            series_id: null,
            title: "Proyek Episode 1",
            packaging: {
              trashedVideoAssets: {
                [trashedVideoId]: {
                  trashedAt: "2026-12-17T08:00:00.000Z",
                  storageBucket: "exports",
                  storagePath: `${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
                },
              },
            },
          },
          {
            id: otherProjId,
            user_id: OWNER_ID,
            series_id: null,
            title: "Proyek Lain Aktif",
            packaging: {},
          },
        ],
        production_runs: [
          {
            id: runId,
            user_id: OWNER_ID,
            project_id: projId,
            status: "completed",
            completed_at: "2026-12-17T07:00:00.000Z",
            final_video_asset_id: trashedVideoId,
            teaser_video_asset_id: null,
          },
        ],
        production_jobs: [],
        video_assets: [
          {
            id: trashedVideoId,
            user_id: OWNER_ID,
            project_id: projId,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: `${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
            file_size_bytes: 4_500_000,
          },
          {
            id: activeVideoId,
            user_id: OWNER_ID,
            project_id: otherProjId,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: `${OWNER_ID}/runs/other/episode-1080p-24fps.mp4`,
            file_size_bytes: 6_000_000,
          },
        ],
        audio_assets: [
          {
            id: "audio-1",
            user_id: OWNER_ID,
            project_id: projId,
            storage_bucket: "audio",
            storage_path: `${OWNER_ID}/audio/voice-1.mp3`,
          },
        ],
        subtitles: [
          {
            id: "sub-1",
            user_id: OWNER_ID,
            project_id: projId,
            storage_bucket: "subtitles",
            storage_path: `${OWNER_ID}/subtitles/ep1.ass`,
          },
        ],
        cost_records: [
          {
            id: "cost-1",
            user_id: OWNER_ID,
            project_id: projId,
            production_run_id: runId,
            amount_usd: 0.42,
          },
        ],
      },
      [
        `exports/${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
        `exports/${OWNER_ID}/runs/other/episode-1080p-24fps.mp4`,
        `audio/${OWNER_ID}/audio/voice-1.mp3`,
        `subtitles/${OWNER_ID}/subtitles/ep1.ass`,
        `mascots/${OWNER_ID}/neoz.png`,
        `references/${OWNER_ID}/vara-ref.png`,
      ]
    );
  }

  it("permanently deletes a Trashed video cleanly while respecting Completed Run Protection and preserving project, audio, subtitles, mascots, and cost_records", async () => {
    const h = buildFixture();
    const res = await permanentlyDeleteTrashedVideo(
      OWNER_ID,
      {
        action: "delete_video_permanently",
        videoAssetId: trashedVideoId,
        confirmPermanentDelete: true,
      },
      h.deps
    );

    expect(res.deleted).toBe(true);
    expect(res.alreadyDeleted).toBe(false);
    expect(res.storageDeletedPaths).toEqual([
      `${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
    ]);
    // Exclusive export deleted from Storage
    expect(
      h.storageFiles.has(`exports/${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`)
    ).toBe(false);
    // Other video, audio, subtitles, mascots, references PRESERVED!
    expect(
      h.storageFiles.has(`exports/${OWNER_ID}/runs/other/episode-1080p-24fps.mp4`)
    ).toBe(true);
    expect(h.storageFiles.has(`audio/${OWNER_ID}/audio/voice-1.mp3`)).toBe(true);
    expect(h.storageFiles.has(`subtitles/${OWNER_ID}/subtitles/ep1.ass`)).toBe(true);
    expect(h.storageFiles.has(`mascots/${OWNER_ID}/neoz.png`)).toBe(true);
    expect(h.storageFiles.has(`references/${OWNER_ID}/vara-ref.png`)).toBe(true);
    // Parent project, audio_assets, subtitles, cost_records PRESERVED in DB!
    expect(h.db.projects.some((p) => p.id === projId)).toBe(true);
    expect(h.db.audio_assets).toHaveLength(1);
    expect(h.db.subtitles).toHaveLength(1);
    expect(h.db.cost_records).toHaveLength(1);
    expect(h.db.video_assets.some((v) => v.id === trashedVideoId)).toBe(false);
    expect(h.db.video_assets.some((v) => v.id === activeVideoId)).toBe(true);

    // Duplicate permanent delete request is idempotent!
    const retry = await permanentlyDeleteTrashedVideo(
      OWNER_ID,
      {
        action: "delete_video_permanently",
        videoAssetId: trashedVideoId,
        confirmPermanentDelete: true,
      },
      h.deps
    );
    expect(retry.deleted).toBe(true);
    expect(retry.alreadyDeleted).toBe(true);
  });

  it("rejects active (non-trashed) video and blocks active processing jobs (409 TASK_NOT_READY)", async () => {
    const h = buildFixture();
    await expect(
      permanentlyDeleteTrashedVideo(
        OWNER_ID,
        {
          action: "delete_video_permanently",
          videoAssetId: activeVideoId,
          confirmPermanentDelete: true,
        },
        h.deps
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Inject active job on projId -> MUST block with TASK_NOT_READY (409)
    h.db.production_jobs.push({
      id: "job-active-1",
      user_id: OWNER_ID,
      project_id: projId,
      status: "processing",
    });

    await expect(
      permanentlyDeleteTrashedVideo(
        OWNER_ID,
        {
          action: "delete_video_permanently",
          videoAssetId: trashedVideoId,
          confirmPermanentDelete: true,
        },
        h.deps
      )
    ).rejects.toMatchObject({ code: "TASK_NOT_READY" });
    expect(
      h.storageFiles.has(`exports/${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`)
    ).toBe(true);
  });

  it("preserves shared Storage file when another video_assets row references the exact same path", async () => {
    const h = buildFixture();
    h.db.video_assets.push({
      id: sharedVideoId,
      user_id: OWNER_ID,
      project_id: otherProjId,
      asset_type: "assembled_episode",
      storage_bucket: "exports",
      storage_path: `${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
      file_size_bytes: 4_500_000,
    });

    const res = await permanentlyDeleteTrashedVideo(
      OWNER_ID,
      {
        action: "delete_video_permanently",
        videoAssetId: trashedVideoId,
        confirmPermanentDelete: true,
      },
      h.deps
    );

    expect(res.storageDeletedPaths).toEqual([]);
    expect(res.storagePreservedPaths).toEqual([
      `exports/${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
    ]);
    expect(
      h.storageFiles.has(`exports/${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`)
    ).toBe(true);
  });

  it("keeps item safely in Trash on Storage failure OR DB failure, and recovers idempotently on retry", async () => {
    const h = buildFixture();
    // 1. Storage failure -> DB and Trash state untouched!
    h.setFailStorageBucket("exports");
    await expect(
      permanentlyDeleteTrashedVideo(
        OWNER_ID,
        {
          action: "delete_video_permanently",
          videoAssetId: trashedVideoId,
          confirmPermanentDelete: true,
        },
        h.deps
      )
    ).rejects.toBeInstanceOf(ProviderError);
    expect(h.db.video_assets.some((v) => v.id === trashedVideoId)).toBe(true);
    const pkgAfterStorageFail = h.db.projects[0]!.packaging as Record<string, Record<string, unknown>>;
    expect(pkgAfterStorageFail.trashedVideoAssets[trashedVideoId]).toBeDefined();

    // 2. Storage succeeds, then DB delete fails -> item STILL stays in Trash!
    h.setFailStorageBucket(null);
    h.db.failNextDeleteTable = "video_assets";
    await expect(
      permanentlyDeleteTrashedVideo(
        OWNER_ID,
        {
          action: "delete_video_permanently",
          videoAssetId: trashedVideoId,
          confirmPermanentDelete: true,
        },
        h.deps
      )
    ).rejects.toBeInstanceOf(ProviderError);
    // Storage file is gone now, but Trash entry is STILL preserved for retry!
    expect(
      h.storageFiles.has(`exports/${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`)
    ).toBe(false);
    const pkgAfterDbFail = h.db.projects[0]!.packaging as Record<string, Record<string, unknown>>;
    expect(pkgAfterDbFail.trashedVideoAssets[trashedVideoId]).toBeDefined();

    // 3. Retry succeeds cleanly (already-missing Storage file treated as idempotent!)
    const retryRes = await permanentlyDeleteTrashedVideo(
      OWNER_ID,
      {
        action: "delete_video_permanently",
        videoAssetId: trashedVideoId,
        confirmPermanentDelete: true,
      },
      h.deps
    );
    expect(retryRes.deleted).toBe(true);
    expect(retryRes.storageAlreadyMissingPaths).toEqual([
      `${OWNER_ID}/runs/${runId}/episode-1080p-24fps.mp4`,
    ]);
    const pkgFinal = h.db.projects[0]!.packaging as Record<string, Record<string, unknown>>;
    expect(pkgFinal.trashedVideoAssets[trashedVideoId]).toBeUndefined();
  });
});

describe("Phase 26E — Safe Permanent Delete (Series) & Empty Trash", () => {
  const trashedSeriesId = "dddddddd-0001-4000-8000-000000000001";
  const activeSeriesId = "dddddddd-0002-4000-8000-000000000002";
  const seriesProjId = "eeeeeeee-0001-4000-8000-000000000001";
  const externalProjId = "eeeeeeee-0002-4000-8000-000000000002";
  const standaloneTrashProjId = "eeeeeeee-0003-4000-8000-000000000003";
  const seriesVideoId = "ffffffff-0001-4000-8000-000000000001";
  const standaloneTrashedVideoId = "ffffffff-0002-4000-8000-000000000002";

  function buildSeriesAndTrashFixture() {
    return createMockTrashHarness(
      {
        series: [
          {
            id: trashedSeriesId,
            user_id: OWNER_ID,
            title: "Kronik Bayangan",
            status: "archived",
            continuity_bible: { trashedAt: "2026-12-17T09:00:00.000Z" },
          },
          {
            id: activeSeriesId,
            user_id: OWNER_ID,
            title: "Serial Aktif Utama",
            status: "active",
            continuity_bible: {},
          },
        ],
        episodes: [
          {
            id: "ep-1",
            user_id: OWNER_ID,
            series_id: trashedSeriesId,
            project_id: seriesProjId,
            title: "Ep 1",
          },
          {
            id: "ep-active-1",
            user_id: OWNER_ID,
            series_id: activeSeriesId,
            project_id: externalProjId,
            title: "Ep Aktif 1",
          },
        ],
        projects: [
          {
            id: seriesProjId,
            user_id: OWNER_ID,
            series_id: trashedSeriesId,
            title: "Kronik Bayangan Ep 1",
            packaging: {},
          },
          {
            id: externalProjId,
            user_id: OWNER_ID,
            series_id: activeSeriesId,
            title: "Serial Aktif Ep 1",
            packaging: {},
          },
          {
            id: standaloneTrashProjId,
            user_id: OWNER_ID,
            series_id: null,
            title: "Video Standalone di Trash",
            packaging: {
              trashedVideoAssets: {
                [standaloneTrashedVideoId]: {
                  trashedAt: "2026-12-17T10:00:00.000Z",
                  storageBucket: "exports",
                  storagePath: `${OWNER_ID}/runs/standalone/ep.mp4`,
                },
              },
            },
          },
        ],
        production_runs: [
          {
            id: "run-series-1",
            user_id: OWNER_ID,
            project_id: seriesProjId,
            status: "completed",
            completed_at: "2026-12-17T08:00:00.000Z",
            final_video_asset_id: seriesVideoId,
          },
          {
            id: "run-standalone-1",
            user_id: OWNER_ID,
            project_id: standaloneTrashProjId,
            status: "completed",
            completed_at: "2026-12-17T08:30:00.000Z",
            final_video_asset_id: standaloneTrashedVideoId,
          },
        ],
        production_jobs: [],
        video_assets: [
          {
            id: seriesVideoId,
            user_id: OWNER_ID,
            project_id: seriesProjId,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: `${OWNER_ID}/runs/series-1/ep1.mp4`,
            file_size_bytes: 5_000_000,
          },
          {
            id: standaloneTrashedVideoId,
            user_id: OWNER_ID,
            project_id: standaloneTrashProjId,
            asset_type: "assembled_episode",
            storage_bucket: "exports",
            storage_path: `${OWNER_ID}/runs/standalone/ep.mp4`,
            file_size_bytes: 3_000_000,
          },
        ],
        audio_assets: [
          {
            id: "aud-exclusive",
            user_id: OWNER_ID,
            project_id: seriesProjId,
            storage_bucket: "audio",
            storage_path: `${OWNER_ID}/audio/series-exclusive.mp3`,
          },
          {
            id: "aud-shared-ref-series",
            user_id: OWNER_ID,
            project_id: seriesProjId,
            storage_bucket: "audio",
            storage_path: `${OWNER_ID}/audio/shared-bgm.mp3`,
          },
          {
            id: "aud-shared-ref-external",
            user_id: OWNER_ID,
            project_id: externalProjId,
            storage_bucket: "audio",
            storage_path: `${OWNER_ID}/audio/shared-bgm.mp3`,
          },
        ],
        subtitles: [
          {
            id: "sub-series-1",
            user_id: OWNER_ID,
            project_id: seriesProjId,
            storage_bucket: "subtitles",
            storage_path: `${OWNER_ID}/subtitles/series-ep1.ass`,
          },
        ],
        cost_records: [
          {
            id: "cost-series-1",
            user_id: OWNER_ID,
            project_id: seriesProjId,
            production_run_id: "run-series-1",
            amount_usd: 1.25,
          },
        ],
      },
      [
        `exports/${OWNER_ID}/runs/series-1/ep1.mp4`,
        `exports/${OWNER_ID}/runs/standalone/ep.mp4`,
        `audio/${OWNER_ID}/audio/series-exclusive.mp3`,
        `audio/${OWNER_ID}/audio/shared-bgm.mp3`,
        `subtitles/${OWNER_ID}/subtitles/series-ep1.ass`,
        `mascots/${OWNER_ID}/neoz.png`,
        `references/${OWNER_ID}/yuji.png`,
      ]
    );
  }

  it("permanently deletes a Trashed series with exact title, preserves shared assets, active series, mascots, and cost_records", async () => {
    const h = buildSeriesAndTrashFixture();

    // Wrong title -> rejected!
    await expect(
      permanentlyDeleteTrashedSeries(
        OWNER_ID,
        {
          action: "delete_series_permanently",
          seriesId: trashedSeriesId,
          confirmPermanentDelete: true,
          confirmSeriesTitle: "Judul Salah",
        },
        h.deps
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Active (non-trashed) series -> rejected!
    await expect(
      permanentlyDeleteTrashedSeries(
        OWNER_ID,
        {
          action: "delete_series_permanently",
          seriesId: activeSeriesId,
          confirmPermanentDelete: true,
          confirmSeriesTitle: "Serial Aktif Utama",
        },
        h.deps
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Exact title on trashed series -> succeeds cleanly!
    const res = await permanentlyDeleteTrashedSeries(
      OWNER_ID,
      {
        action: "delete_series_permanently",
        seriesId: trashedSeriesId,
        confirmPermanentDelete: true,
        confirmSeriesTitle: "Kronik Bayangan",
      },
      h.deps
    );

    expect(res.deleted).toBe(true);
    expect(res.deletedEpisodeCount).toBe(1);
    expect(res.deletedProjectCount).toBe(1);
    expect(res.storageDeletedPaths).toContain(`exports/${OWNER_ID}/runs/series-1/ep1.mp4`);
    expect(res.storageDeletedPaths).toContain(`audio/${OWNER_ID}/audio/series-exclusive.mp3`);
    expect(res.storageDeletedPaths).toContain(`subtitles/${OWNER_ID}/subtitles/series-ep1.ass`);
    // Shared BGM referenced by active series MUST be preserved!
    expect(res.storagePreservedSharedPaths).toContain(`audio/${OWNER_ID}/audio/shared-bgm.mp3`);
    expect(h.storageFiles.has(`audio/${OWNER_ID}/audio/shared-bgm.mp3`)).toBe(true);
    // Mascots, references, active series, and cost_records MUST remain untouched!
    expect(h.storageFiles.has(`mascots/${OWNER_ID}/neoz.png`)).toBe(true);
    expect(h.storageFiles.has(`references/${OWNER_ID}/yuji.png`)).toBe(true);
    expect(h.db.series.some((s) => s.id === activeSeriesId)).toBe(true);
    expect(h.db.series.some((s) => s.id === trashedSeriesId)).toBe(false);
    expect(h.db.cost_records).toHaveLength(1);
  });

  it("Empty Trash previews accurately, requires exact 'EMPTY TRASH', skips active items safely, and never touches non-trashed or protected buckets", async () => {
    expect(
      emptyTrashSchema.safeParse({
        action: "empty_trash",
        confirmEmptyTrash: true,
        confirmPhrase: "empty trash",
      }).success
    ).toBe(false);

    const h = buildSeriesAndTrashFixture();
    // Make the standalone trashed video actively processing so Empty Trash MUST skip it!
    h.db.production_jobs.push({
      id: "job-active-standalone",
      user_id: OWNER_ID,
      project_id: standaloneTrashProjId,
      status: "processing",
    });

    const preview = await previewOwnerTrashDeletion(OWNER_ID, h.deps);
    expect(preview.safeSeriesCount).toBe(1);
    expect(preview.skippedCount).toBe(1);

    const result = await emptyOwnerTrash(
      OWNER_ID,
      {
        action: "empty_trash",
        confirmEmptyTrash: true,
        confirmPhrase: "EMPTY TRASH",
      },
      h.deps
    );

    expect(result.ok).toBe(true);
    expect(result.deletedSeries).toHaveLength(1);
    expect(result.deletedVideos).toHaveLength(0);
    expect(result.skippedItems).toHaveLength(1);
    expect(result.skippedItems[0]!.id).toBe(standaloneTrashedVideoId);
    // Active series & skipped standalone video & shared assets & mascots are untouched!
    expect(h.db.series.some((s) => s.id === activeSeriesId)).toBe(true);
    expect(h.storageFiles.has(`exports/${OWNER_ID}/runs/standalone/ep.mp4`)).toBe(true);
    expect(h.storageFiles.has(`audio/${OWNER_ID}/audio/shared-bgm.mp3`)).toBe(true);
    expect(h.storageFiles.has(`mascots/${OWNER_ID}/neoz.png`)).toBe(true);
    expect(h.storageFiles.has(`references/${OWNER_ID}/yuji.png`)).toBe(true);
  });
});

describe("Phase 26F — Security Guards (Path Traversal, Protected Buckets, Cross-Owner & Auth)", () => {
  it("blocks protected buckets ('mascots', 'references'), path traversal, wildcards, folder wipes, and cross-owner paths", async () => {
    const storage = new SupabaseProductionStorage();

    await expect(
      storage.removeObjects({
        ownerId: OWNER_ID,
        bucket: "mascots",
        paths: [`${OWNER_ID}/neoz.png`],
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      storage.removeObjects({
        ownerId: OWNER_ID,
        bucket: "references",
        paths: [`${OWNER_ID}/vara.png`],
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      storage.removeObjects({
        ownerId: OWNER_ID,
        bucket: "exports",
        paths: [`${OWNER_ID}/../other/file.mp4`],
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      storage.removeObjects({
        ownerId: OWNER_ID,
        bucket: "exports",
        paths: [`${OTHER_OWNER_ID}/runs/1/ep.mp4`],
      })
    ).rejects.toMatchObject({ code: "AUTH_ERROR" });

    await expect(
      storage.removeObjects({
        ownerId: OWNER_ID,
        bucket: "exports",
        paths: [`${OWNER_ID}/`],
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      storage.removeObjects({
        ownerId: OWNER_ID,
        bucket: "exports",
        paths: [`${OWNER_ID}/runs/*`],
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("rejects malformed/unconfirmed delete schemas strictly", () => {
    expect(
      trashDeleteActionSchema.safeParse({
        action: "delete_video_permanently",
        videoAssetId: "not-a-uuid",
        confirmPermanentDelete: true,
      }).success
    ).toBe(false);

    expect(
      trashDeleteActionSchema.safeParse({
        action: "delete_video_permanently",
        videoAssetId: "11111111-1111-4111-8111-111111111111",
        confirmPermanentDelete: false,
      }).success
    ).toBe(false);
  });

  it("rejects unauthenticated requests on /api/studio/trash fail-closed", async () => {
    vi.resetModules();
    const { GET, DELETE } = await import("@/app/api/studio/trash/route");
    const getRes = await GET();
    expect([401, 503]).toContain(getRes.status);

    const delReq = new Request("http://localhost:3000/api/studio/trash", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "empty_trash",
        confirmEmptyTrash: true,
        confirmPhrase: "EMPTY TRASH",
      }),
    });
    const delRes = await DELETE(delReq as unknown as import("next/server").NextRequest);
    expect([401, 503]).toContain(delRes.status);
  });
});
