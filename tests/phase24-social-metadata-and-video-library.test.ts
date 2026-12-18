import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import {
  GET as publishingGet,
  PATCH as publishingPatch,
  POST as publishingPost,
} from "@/app/api/production/publishing/route";
import {
  DELETE as seriesDelete,
  GET as seriesGet,
} from "@/app/api/studio/series/route";
import {
  DELETE as videosDelete,
  GET as videosGet,
  PATCH as videosPatch,
} from "@/app/api/studio/videos/route";
import {
  buildDeterministicSocialMediaMetadata,
  buildSocialMetadataPromptMessages,
  generateAiSocialMediaMetadata,
  sanitizeRelevantHashtags,
  sanitizeYoutubeTags,
  type SocialMediaMetadataContext,
} from "@/lib/brain";
import {
  applySocialMetadataToPublishingPackage,
  buildPublishingPackage,
  extractSocialMetadataFromPublishingRow,
} from "@/lib/production/publishing-package";
import { ProviderError } from "@/lib/providers/errors";
import { createSumopodAdapter } from "@/lib/providers/sumopod-deepseek";
import {
  getSeriesDeletionImpact,
  trashOwnerSeries,
  type StudioSeriesWithEpisodes,
} from "@/lib/studio/draft-series-repository";
import {
  buildFinalVideoLibraryItems,
  buildVideoLibraryGroups,
  restoreOwnerFinalVideo,
  trashOwnerFinalVideo,
} from "@/lib/studio/final-video-library";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeSampleContext(
  overrides: Partial<SocialMediaMetadataContext> = {}
): SocialMediaMetadataContext {
  return {
    projectId: "11111111-1111-4111-8111-111111111111",
    productionRunId: "22222222-2222-4222-8222-222222222222",
    projectTitle: "Misteri Perpustakaan Aleksandria",
    contentType: "informational",
    language: "id",
    platform: "youtube",
    aspectRatio: "16:9",
    durationSeconds: 180,
    genres: ["History", "Education"],
    storySummary:
      "Neoz dan Vara menelusuri fakta sejarah penyalinan gulungan kapal dagang di Perpustakaan Aleksandria serta membantah mitos kehancurannya dalam satu malam.",
    hook: "Benarkah Perpustakaan Aleksandria musnah terbakar dalam satu malam saja?",
    characters: [
      { slug: "neoz", name: "Neoz", role: "presenter" },
      { slug: "vara", name: "Vara", role: "co-host" },
    ],
    scenes: [
      {
        sceneNumber: 1,
        title: "Mitos Satu Malam",
        durationSeconds: 30,
        visualSummary: "Aula batu Aleksandria di bawah cahaya matahari Mediterania",
        dialogueExcerpt: "Neoz: Benarkah Perpustakaan Aleksandria hancur hanya dalam satu malam?",
        characterSlugs: ["neoz"],
      },
      {
        sceneNumber: 2,
        title: "Aturan Gulungan Kapal",
        durationSeconds: 45,
        visualSummary: "Pelabuhan Aleksandria penuh kapal dagang kuno",
        dialogueExcerpt: "Vara: Setiap kapal wajib meminjamkan gulungan naskah untuk disalin ilmuwan.",
        characterSlugs: ["vara"],
      },
    ],
    chapters: [
      { timestamp: "00:00", startSeconds: 0, label: "Mitos Satu Malam" },
      { timestamp: "00:30", startSeconds: 30, label: "Aturan Gulungan Kapal" },
    ],
    series: {
      seriesId: "33333333-3333-4333-8333-333333333333",
      seriesTitle: "Arsip Peradaban Kuno",
      seriesSynopsis: "Serial dokumenter anime yang membedah mitos dan fakta sejarah dunia.",
      episodeNumber: 2,
      episodeTitle: "Misteri Perpustakaan Aleksandria",
      previousEpisodeTitles: ["EP 01: Rahasia Mesin Antikythera"],
      continuitySummary: "Melanjutkan penelusuran pusat pengetahuan Mediterania kuno.",
    },
    ...overrides,
  };
}

describe("Phase 24 — AI Social Media Metadata Generator & Video Library / Series Manager ($0.00 Mocked)", () => {
  it("1. generates validated AI Social Media Metadata via fixed deepseek-v4-flash grounded in video content, strips spam hashtags, preserves series consistency, and supports ID + EN", async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return jsonResponse({
        id: "chatcmpl_social_meta_id",
        model: "deepseek-v4-flash",
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                videoTitle: "Arsip Peradaban Kuno EP 02: Fakta Sebenarnya Perpustakaan Aleksandria",
                videoDescription:
                  "Neoz dan Vara membongkar aturan penyalinan naskah kapal dagang dan penyebab kemunduran bertahap Perpustakaan Aleksandria.",
                tiktokCaption:
                  "Katanya Perpustakaan Aleksandria habis dalam semalam? Ternyata begini fakta sejarahnya menurut Neoz & Vara! #ShaaProduction #SejarahDunia #Aleksandria",
                youtubeDescription:
                  "Benarkah Perpustakaan Aleksandria musnah dalam satu malam?\n\nDi Episode 02 Arsip Peradaban Kuno, Neoz dan Vara menelusuri kebijakan penyalinan gulungan kapal dagang hingga kemunduran bertahap perpustakaan terbesar dunia kuno.\n\n00:00 Mitos Satu Malam\n00:30 Aturan Gulungan Kapal\n\nTulis topik sejarah berikutnya di komentar!",
                youtubeShortsDescription:
                  "Mitos vs Fakta Perpustakaan Aleksandria bersama Neoz & Vara di Arsip Peradaban Kuno! #ShaaProduction #Shorts",
                hashtags: [
                  "#fyp",
                  "#viral",
                  "#foryoupage",
                  "#ShaaProduction",
                  "#PerpustakaanAleksandria",
                  "#SejarahDunia",
                  "#Neoz",
                  "#Vara",
                ],
                youtubeTags: [
                  "Perpustakaan Aleksandria",
                  "sejarah dunia kuno",
                  "Arsip Peradaban Kuno",
                  "anime edukasi Indonesia",
                  "viral",
                  "ShaaProduction",
                ],
                callToAction:
                  "Tulis topik sejarah yang ingin dibedah Neoz & Vara di episode Arsip Peradaban Kuno berikutnya!",
                seriesTitle: "Wrong Altered Title Should Be Normalized",
                episodeDescription:
                  "Episode 02 membedah kebijakan penyalinan naskah kapal dan kemunduran bertahap Perpustakaan Aleksandria.",
              }),
              reasoning_content: "Grounded in scene dialogue and series continuity.",
            },
          },
        ],
        usage: {
          prompt_tokens: 720,
          completion_tokens: 480,
          completion_tokens_details: { reasoning_tokens: 210 },
          total_tokens: 1200,
        },
      });
    });

    const adapter = createSumopodAdapter({
      apiKey: "sk-mock-social-meta",
      model: "deepseek-v4-flash",
      fetchImpl: mockFetch,
    });

    const ctx = makeSampleContext();
    const { metadata, meta } = await generateAiSocialMediaMetadata(ctx, {
      deepseekAdapter: adapter,
    });

    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]?.model).toBe("deepseek-v4-flash");
    expect(Number(sentPayloads[0]?.max_tokens ?? 0)).toBeGreaterThanOrEqual(6_000);
    // Prompt carries actual scene dialogue & series continuity, NOT just the title
    const msgs = buildSocialMetadataPromptMessages(ctx);
    expect(msgs[1]?.content).toContain("Aturan Gulungan Kapal");
    expect(msgs[1]?.content).toContain("EP 01: Rahasia Mesin Antikythera");

    expect(metadata.generationSource).toBe("ai_brain_deepseek");
    expect(metadata.modelId).toBe("deepseek-v4-flash");
    expect(metadata.language).toBe("id");
    expect(metadata.autoPublishEnabled).toBe(false);
    // Canonical series title strictly preserved across episodes!
    expect(metadata.seriesTitle).toBe("Arsip Peradaban Kuno");
    expect(metadata.episodeDescription).toContain("Episode 02");
    // Distinct TikTok vs YouTube formatting
    expect(metadata.tiktokCaption).not.toBe(metadata.youtubeDescription);
    expect(metadata.youtubeShortsDescription).toContain("#Shorts");
    // Generic spam hashtags stripped cleanly
    expect(metadata.hashtags).not.toContain("#fyp");
    expect(metadata.hashtags).not.toContain("#viral");
    expect(metadata.hashtags).not.toContain("#foryoupage");
    expect(metadata.hashtags).toContain("#ShaaProduction");
    expect(metadata.hashtags).toContain("#PerpustakaanAleksandria");
    expect(metadata.youtubeTags).not.toContain("viral");
    expect(metadata.youtubeTags).toContain("Perpustakaan Aleksandria");
    expect(meta.usage.totalTokens).toBe(1200);

    // English standalone video: language=en, seriesTitle & episodeDescription strictly null
    const enStandalone = buildDeterministicSocialMediaMetadata(
      makeSampleContext({
        language: "en",
        projectTitle: "Rain Over Harbor Clocktower",
        contentType: "entertainment",
        series: null,
      })
    );
    expect(enStandalone.language).toBe("en");
    expect(enStandalone.seriesTitle).toBeNull();
    expect(enStandalone.episodeDescription).toBeNull();
    expect(enStandalone.autoPublishEnabled).toBe(false);
    expect(sanitizeRelevantHashtags(["#fyp", "#trending", "#Anime"], ["#OriginalAnime"])).not.toContain("#fyp");
    expect(sanitizeYoutubeTags(["viral", "2D Anime"], ["ShaaProduction"])).not.toContain("viral");
  });

  it("2. enforces finish_reason=length truncation rejection & bounded 1-retry recovery on Social Metadata (NEVER saves partial JSON)", async () => {
    let calls = 0;
    const truncFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      calls += 1;
      return jsonResponse({
        id: `chatcmpl_meta_trunc_${calls}`,
        model: "deepseek-v4-flash",
        choices: [
          {
            finish_reason: "length",
            message: {
              content: '{"videoTitle":"Cut Off Partial Metadata',
              reasoning_content: "Exhausted budget...",
            },
          },
        ],
        usage: {
          prompt_tokens: 600,
          completion_tokens: 6656,
          completion_tokens_details: { reasoning_tokens: 6640 },
          total_tokens: 7256,
        },
      });
    });

    const adapter = createSumopodAdapter({
      apiKey: "sk-mock-meta-trunc",
      model: "deepseek-v4-flash",
      fetchImpl: truncFetch,
    });

    await expect(
      generateAiSocialMediaMetadata(makeSampleContext(), { deepseekAdapter: adapter })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderError &&
        err.code === "VALIDATION_ERROR" &&
        err.upstreamCode === "FINISH_REASON_LENGTH" &&
        err.message.includes("partial JSON discarded")
    );
    // Bounded recovery executed exactly 1 retry (2 total calls), zero infinite loop!
    expect(calls).toBe(2);
  });

  it("3. persists & hydrates SocialMediaMetadataPackage cleanly inside production_publishing_packages without new SQL migration", () => {
    const basePkg = buildPublishingPackage({
      productionRunId: "22222222-2222-4222-8222-222222222222",
      projectId: "11111111-1111-4111-8111-111111111111",
      projectTitle: "Misteri Perpustakaan Aleksandria",
      seriesId: "33333333-3333-4333-8333-333333333333",
      seriesTitle: "Arsip Peradaban Kuno",
      episodeNumber: 2,
      episodeTitle: "Misteri Perpustakaan Aleksandria",
      storySummary: "Fakta penyalinan naskah kapal dagang di Aleksandria.",
      genres: ["History"],
      presenterSlug: "neoz",
      language: "id",
      clips: [{ clipOrder: 1, sceneTitle: "Mitos Satu Malam", durationSeconds: 6, characterSlugs: ["neoz"] }],
      finalExportStoragePath: "owner-1/proj-1/run-1/final.mp4",
    });

    expect(basePkg.socialMetadata).toBeTruthy();
    expect(basePkg.socialMetadata?.autoPublishEnabled).toBe(false);

    const updated = applySocialMetadataToPublishingPackage(basePkg, {
      ...basePkg.socialMetadata!,
      videoTitle: "Judul Custom Owner",
      generationSource: "owner_edited",
      editedAt: "2026-12-18T06:00:00Z",
    });

    const hydrated = extractSocialMetadataFromPublishingRow({
      id: "pkg-row-1",
      language: updated.language,
      video_title: updated.videoTitle,
      description: updated.description,
      caption: updated.caption,
      hashtags: updated.hashtags,
      short_form_bundle: {
        ...updated.shortFormBundle,
        aiSocialMetadata: updated.socialMetadata,
      },
    });

    expect(hydrated?.videoTitle).toBe("Judul Custom Owner");
    expect(hydrated?.generationSource).toBe("owner_edited");
    expect(hydrated?.seriesTitle).toBe("Arsip Peradaban Kuno");
    expect(hydrated?.autoPublishEnabled).toBe(false);
  });

  it("4. groups Video Library by Series, Project, Individual, and Trash while joining persisted metadata and processing state", () => {
    const items = buildFinalVideoLibraryItems({
      runs: [
        {
          id: "run-ep1",
          project_id: "proj-ep1",
          episode_id: "ep-1",
          title: "Ep 1",
          status: "completed",
          final_video_asset_id: "asset-ep1",
          teaser_video_asset_id: null,
          completed_at: "2026-12-17T10:00:00Z",
          created_at: "2026-12-17T09:00:00Z",
        },
        {
          id: "run-solo",
          project_id: "proj-solo",
          episode_id: null,
          title: "Solo Anime",
          status: "completed",
          final_video_asset_id: "asset-solo",
          teaser_video_asset_id: null,
          completed_at: "2026-12-18T05:00:00Z",
          created_at: "2026-12-18T04:00:00Z",
        },
        {
          id: "run-trashed",
          project_id: "proj-trashed",
          episode_id: null,
          title: "Trashed Video",
          status: "completed",
          final_video_asset_id: "asset-trashed",
          teaser_video_asset_id: null,
          completed_at: "2026-12-16T05:00:00Z",
          created_at: "2026-12-16T04:00:00Z",
        },
      ],
      assets: [
        {
          id: "asset-ep1",
          project_id: "proj-ep1",
          episode_id: "ep-1",
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: "owner/proj-ep1/ep1.mp4",
          native_resolution: "768P",
          export_resolution: "1080p",
          resolution_disclosure: "",
          aspect_ratio: "16:9",
          fps: 24,
          duration_seconds: 120,
          file_size_bytes: 50_000_000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-17T10:00:00Z",
          created_at: "2026-12-17T10:00:00Z",
        },
        {
          id: "asset-solo",
          project_id: "proj-solo",
          episode_id: null,
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: "owner/proj-solo/solo.mp4",
          native_resolution: "768P",
          export_resolution: "720p",
          resolution_disclosure: "",
          aspect_ratio: "9:16",
          fps: 24,
          duration_seconds: 30,
          file_size_bytes: 15_000_000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-18T05:00:00Z",
          created_at: "2026-12-18T05:00:00Z",
        },
        {
          id: "asset-trashed",
          project_id: "proj-trashed",
          episode_id: null,
          asset_type: "assembled_episode",
          storage_bucket: "exports",
          storage_path: "owner/proj-trashed/old.mp4",
          native_resolution: "768P",
          export_resolution: "720p",
          resolution_disclosure: "",
          aspect_ratio: "16:9",
          fps: 24,
          duration_seconds: 45,
          file_size_bytes: 12_000_000,
          has_native_audio: true,
          branding_applied: true,
          archived_at: "2026-12-16T05:00:00Z",
          created_at: "2026-12-16T05:00:00Z",
        },
      ],
      projects: [
        { id: "proj-ep1", series_id: "ser-1", title: "Arsip EP 1", content_type: "informational", dialogue_language: "id" },
        { id: "proj-solo", series_id: null, title: "Solo Anime", content_type: "entertainment", dialogue_language: "en" },
        {
          id: "proj-trashed",
          series_id: null,
          title: "Trashed Video",
          packaging: {
            trashedVideoAssets: {
              "asset-trashed": { trashedAt: "2026-12-18T01:00:00Z" },
            },
          },
        },
      ],
      episodes: [{ id: "ep-1", series_id: "ser-1", project_id: "proj-ep1", episode_number: 1, title: "Antikythera" }],
      series: [{ id: "ser-1", title: "Arsip Peradaban Kuno" }],
      publishingPackages: [
        {
          production_run_id: "run-ep1",
          project_id: "proj-ep1",
          language: "id",
          video_title: "AI Title Ep 1",
          short_form_bundle: {
            aiSocialMetadata: {
              videoTitle: "AI Title Ep 1",
              videoDescription: "Desc",
              tiktokCaption: "TikTok",
              youtubeDescription: "YouTube",
              youtubeShortsDescription: "Shorts #Shorts",
              hashtags: ["#ShaaProduction"],
              youtubeTags: ["ShaaProduction"],
              callToAction: "Follow",
              seriesTitle: "Arsip Peradaban Kuno",
              episodeDescription: "Ep 1 desc",
              language: "id",
              generationSource: "ai_brain_deepseek",
              modelId: "deepseek-v4-flash",
              generatedAt: "2026-12-17T10:01:00Z",
              editedAt: null,
              autoPublishEnabled: false,
            },
          },
        },
      ],
      activeProcessingProjectIds: new Set(["proj-solo"]),
      includeTrashed: true,
    });

    const seriesList: StudioSeriesWithEpisodes[] = [
      {
        id: "ser-1",
        title: "Arsip Peradaban Kuno",
        synopsis: "Dokumenter anime",
        visualIdentity: "",
        voiceBibleNotes: "",
        contentType: "informational",
        platform: "youtube",
        genres: ["History"],
        targetEpisodes: 3,
        completedEpisodes: 1,
        endingType: "complete",
        presenterSlug: "neoz",
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        targetResolution: "1080p",
        status: "active",
        continuityNotes: "",
        trashedAt: null,
        createdAt: "2026-12-17T00:00:00Z",
        updatedAt: "2026-12-17T10:00:00Z",
        episodes: [
          {
            id: "ep-1",
            seriesId: "ser-1",
            projectId: "proj-ep1",
            episodeNumber: 1,
            title: "Antikythera",
            synopsis: "",
            targetDurationSeconds: 120,
            continuitySummary: "",
            status: "completed",
            createdAt: "2026-12-17T00:00:00Z",
            updatedAt: "2026-12-17T10:00:00Z",
          },
        ],
      },
    ];

    const grouped = buildVideoLibraryGroups({ allVideos: items, allSeries: seriesList });
    expect(grouped.activeVideos).toHaveLength(2);
    expect(grouped.trashedVideos).toHaveLength(1);
    expect(grouped.trashedVideos[0]?.videoAssetId).toBe("asset-trashed");
    expect(grouped.individualVideos).toHaveLength(1);
    expect(grouped.individualVideos[0]?.videoAssetId).toBe("asset-solo");
    expect(grouped.individualVideos[0]?.isProcessing).toBe(true);
    expect(grouped.seriesGroups).toHaveLength(1);
    expect(grouped.seriesGroups[0]?.completedVideosCount).toBe(1);
    expect(grouped.seriesGroups[0]?.videos[0]?.publishingStatus).toBe("ai_ready");
  });

  it("5. enforces safe individual video soft-delete (blocks processing videos, preserves parent series & files, restores cleanly)", async () => {
    const projectUpdates: Array<Record<string, unknown>> = [];
    const makeFakeAdmin = (isProcessing: boolean) => ({
      from: (table: string) => {
        if (table === "video_assets") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                      project_id: "11111111-1111-4111-8111-111111111111",
                      storage_bucket: "exports",
                      storage_path: "owner/proj/final.mp4",
                      asset_type: "assembled_episode",
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "production_runs" || table === "production_jobs") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    limit: async () => ({
                      data: isProcessing ? [{ id: "active-1", status: "processing" }] : [],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "projects") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: "11111111-1111-4111-8111-111111111111", packaging: {} },
                    error: null,
                  }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              projectUpdates.push(patch);
              return {
                eq: () => ({
                  eq: async () => ({ data: null, error: null }),
                }),
              };
            },
          };
        }
        throw new Error(`Unexpected table ${table} (series/storage MUST NOT be deleted!)`);
      },
    });

    // Processing video MUST be rejected (TASK_NOT_READY -> HTTP 409)
    await expect(
      trashOwnerFinalVideo(
        "owner-1",
        { videoAssetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", confirmSoftDelete: true },
        makeFakeAdmin(true) as never
      )
    ).rejects.toMatchObject({ code: "TASK_NOT_READY" });

    // Non-processing video soft-deletes cleanly without touching series or Storage!
    const trashed = await trashOwnerFinalVideo(
      "owner-1",
      { videoAssetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", confirmSoftDelete: true },
      makeFakeAdmin(false) as never
    );
    expect(trashed.hardDeleted).toBe(false);
    expect(trashed.parentSeriesPreserved).toBe(true);
    expect(trashed.storageFilesPreserved).toBe(true);
    expect(projectUpdates).toHaveLength(1);

    // Restore removes marker cleanly
    const restored = await restoreOwnerFinalVideo(
      "owner-1",
      { videoAssetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", action: "restore" },
      makeFakeAdmin(false) as never
    );
    expect(restored.restored).toBe(true);
  });

  it("6. computes exact series deletion impact, blocks processing series, requires title confirmation, and performs soft-delete ONLY", async () => {
    const seriesUpdates: Array<Record<string, unknown>> = [];
    const makeFakeAdmin = (hasActiveProcessing: boolean) => ({
      from: (table: string) => {
        if (table === "series") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "33333333-3333-4333-8333-333333333333",
                      title: "Arsip Peradaban Kuno",
                      status: "active",
                      continuity_bible: { synopsis: "Dokumenter sejarah" },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              seriesUpdates.push(patch);
              return {
                eq: () => ({
                  eq: async () => ({ data: null, error: null }),
                }),
              };
            },
          };
        }
        if (table === "episodes") {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({
                  data: [
                    { id: "ep-1", project_id: "p1", status: "completed" },
                    { id: "ep-2", project_id: "p2", status: "planned" },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "projects") {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({
                  data: [{ id: "p1", stage: "completed" }, { id: "p2", stage: "create" }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "production_runs") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: hasActiveProcessing
                    ? [{ id: "r1", status: "processing", final_video_asset_id: null }]
                    : [{ id: "r1", status: "completed", final_video_asset_id: "v1" }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "production_jobs") {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  in: async () => ({
                    data: hasActiveProcessing ? [{ id: "j1", status: "processing" }] : [],
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "video_assets") {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  eq: () => ({
                    in: async () => ({
                      data: [{ id: "v1", asset_type: "assembled_episode", storage_bucket: "exports", file_size_bytes: 9_000_000 }],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "audio_assets") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({ data: [{ id: "a1" }, { id: "a2" }], error: null }),
              }),
            }),
          };
        }
        if (table === "subtitle_assets") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({ data: [{ id: "sub1" }], error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const impact = await getSeriesDeletionImpact(
      "owner-1",
      "33333333-3333-4333-8333-333333333333",
      makeFakeAdmin(false) as never
    );
    expect(impact.episodeCount).toBe(2);
    expect(impact.completedVideoCount).toBe(1);
    expect(impact.audioAssetCount).toBe(2);
    expect(impact.subtitleAssetCount).toBe(1);
    expect(impact.canSoftDelete).toBe(true);

    // Wrong confirmation title MUST be rejected
    await expect(
      trashOwnerSeries(
        "owner-1",
        {
          seriesId: "33333333-3333-4333-8333-333333333333",
          confirmDelete: true,
          confirmSeriesTitle: "Wrong Title",
        },
        makeFakeAdmin(false) as never
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Active processing series MUST be blocked (TASK_NOT_READY -> HTTP 409)
    await expect(
      trashOwnerSeries(
        "owner-1",
        {
          seriesId: "33333333-3333-4333-8333-333333333333",
          confirmDelete: true,
          confirmSeriesTitle: "Arsip Peradaban Kuno",
        },
        makeFakeAdmin(true) as never
      )
    ).rejects.toMatchObject({ code: "TASK_NOT_READY" });

    // Confirmed non-processing series soft-deletes cleanly with zero hard-deletes!
    const res = await trashOwnerSeries(
      "owner-1",
      {
        seriesId: "33333333-3333-4333-8333-333333333333",
        confirmDelete: true,
        confirmSeriesTitle: "Arsip Peradaban Kuno",
      },
      makeFakeAdmin(false) as never
    );
    expect(res.hardDeleted).toBe(false);
    expect(res.storageFilesPreserved).toBe(true);
    expect(seriesUpdates).toHaveLength(1);
    expect(seriesUpdates[0]?.status).toBe("archived");
  });

  it("7. enforces fail-closed owner-only auth (401/503) across publishing metadata, video trash/restore, and series impact/delete routes", async () => {
    const calls = [
      () => publishingGet(new NextRequest("http://localhost/api/production/publishing?projectId=11111111-1111-4111-8111-111111111111")),
      () =>
        publishingPost(
          new NextRequest("http://localhost/api/production/publishing", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              projectId: "11111111-1111-4111-8111-111111111111",
              productionRunId: "22222222-2222-4222-8222-222222222222",
            }),
          })
        ),
      () =>
        publishingPatch(
          new NextRequest("http://localhost/api/production/publishing", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          })
        ),
      () => videosGet(new NextRequest("http://localhost/api/studio/videos?includeTrashed=1")),
      () =>
        videosDelete(
          new NextRequest("http://localhost/api/studio/videos", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              videoAssetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              confirmSoftDelete: true,
            }),
          })
        ),
      () =>
        videosPatch(
          new NextRequest("http://localhost/api/studio/videos", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              videoAssetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              action: "restore",
            }),
          })
        ),
      () => seriesGet(new NextRequest("http://localhost/api/studio/series?impactSeriesId=33333333-3333-4333-8333-333333333333")),
      () =>
        seriesDelete(
          new NextRequest("http://localhost/api/studio/series", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              seriesId: "33333333-3333-4333-8333-333333333333",
              confirmDelete: true,
              confirmSeriesTitle: "Arsip Peradaban Kuno",
            }),
          })
        ),
    ];

    for (const call of calls) {
      const res = await call();
      expect([401, 503]).toContain(res.status);
    }
  });
});
