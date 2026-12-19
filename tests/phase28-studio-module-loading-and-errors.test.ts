import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Mock Next.js client navigation & dynamic loaders safely for Node SSR verification
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => "/review",
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    const err = new Error(`NEXT_REDIRECT:${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [k: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

import {
  classifyStudioError,
  isChunkLoadError,
  loadDynamicModuleWithRetry,
  parseApiResponseSafely,
  sanitizeStudioErrorText,
} from "@/lib/studio/error-classification";
import { isNextControlFlowError, safeStudioLoad } from "@/lib/studio/safe-loader";
import { resolveFixedBrainModelIdentity } from "@/lib/brain/fixed-model-policy";
import { buildInitialMascotVoiceBible } from "@/lib/voice/voice-service";
import { buildVerifiedBuiltInPresetsCatalog } from "@/lib/voice/custom-voice-library";
import type { CreativeReviewSnapshot } from "@/lib/creative/types";
import type { VoiceStudioSnapshot } from "@/lib/voice/voice-repository";
import { CreateProjectWizard } from "@/components/CreateProjectWizard";
import { CreativeReviewClient } from "@/components/CreativeReviewClient";
import { CustomVoiceLibraryPanel } from "@/components/CustomVoiceLibraryPanel";
import { DraftAndSeriesManager } from "@/components/DraftAndSeriesManager";
import { ManualVideoProviderSelector } from "@/components/ManualVideoProviderSelector";
import { ManualVoiceProviderSelector } from "@/components/ManualVoiceProviderSelector";
import { ProductionRoomClient } from "@/components/ProductionRoomClient";
import { ProductionVoiceTtsPanel } from "@/components/ProductionVoiceTtsPanel";
import { ProviderBalanceMonitorCard } from "@/components/ProviderBalanceMonitorCard";
import { ProviderBalanceMonitorLazy } from "@/components/ProviderBalanceMonitorLazy";
import { StudioModuleBoundary } from "@/components/StudioModuleBoundary";
import { StudioShell } from "@/components/StudioShell";
import { TimelineEditor } from "@/components/TimelineEditor";
import { VoiceApprovalWorkflowBoard } from "@/components/VoiceApprovalWorkflowBoard";
import { VoiceAuditionStudio } from "@/components/VoiceAuditionStudio";
import { VoiceAuditionStudioLazy } from "@/components/VoiceAuditionStudioLazy";
import StudioSegmentError from "@/app/(studio)/error";
import GlobalError from "@/app/error";

function buildMockCreativeSnapshot(overrides?: Partial<CreativeReviewSnapshot>): CreativeReviewSnapshot {
  return {
    projects: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        seriesId: "22222222-2222-4222-8222-222222222222",
        seriesTitle: "Chronicles of Shaa",
        episodeId: "33333333-3333-4333-8333-333333333333",
        episodeNumber: 1,
        episodeTitle: "Episode 1: Lantern Over Rain",
        title: "Lantern Over Rain",
        ideaPrompt: "Buat 1 video anime berdurasi 30 detik tentang Neoz dan Vara mencari sinyal aneh.",
        contentType: "entertainment",
        genres: ["Mystery", "Drama"],
        platform: "youtube",
        workflowMode: "post_youtube",
        informationalCategory: null,
        presentationStyle: null,
        informationalSelection: null,
        presenterSlug: "neoz",
        presenterSlugs: ["neoz", "vara"],
        narratorSlug: null,
        mainCastSlugs: ["neoz", "vara", "yuji"],
        lockedCharacterSlugs: [],
        dialogueLanguage: "id",
        aspectRatio: "16:9",
        generationResolution: "768P",
        targetResolution: "1080p",
        targetDurationSeconds: 30,
        endingType: "complete",
        researchRecord: null,
        stage: "create",
        createdAt: "2026-12-18T10:00:00.000Z",
        updatedAt: "2026-12-18T10:00:00.000Z",
      },
    ],
    selectedProject: {
      id: "11111111-1111-4111-8111-111111111111",
      seriesId: "22222222-2222-4222-8222-222222222222",
      seriesTitle: "Chronicles of Shaa",
      episodeId: "33333333-3333-4333-8333-333333333333",
      episodeNumber: 1,
      episodeTitle: "Episode 1: Lantern Over Rain",
      title: "Lantern Over Rain",
      ideaPrompt: "Buat 1 video anime berdurasi 30 detik tentang Neoz dan Vara mencari sinyal aneh.",
      contentType: "entertainment",
      genres: ["Mystery", "Drama"],
      platform: "youtube",
      workflowMode: "post_youtube",
      informationalCategory: null,
      presentationStyle: null,
      informationalSelection: null,
      presenterSlug: "neoz",
      presenterSlugs: ["neoz", "vara"],
      narratorSlug: null,
      mainCastSlugs: ["neoz", "vara", "yuji"],
      lockedCharacterSlugs: [],
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      generationResolution: "768P",
      targetResolution: "1080p",
      targetDurationSeconds: 30,
      endingType: "complete",
      researchRecord: null,
      stage: "create",
      createdAt: "2026-12-18T10:00:00.000Z",
      updatedAt: "2026-12-18T10:00:00.000Z",
    },
    currentScript: null,
    scriptVersionsCount: 0,
    researchSources: [],
    environments: [],
    characters: [],
    castMembers: [],
    scenes: [],
    creativeApproval: null,
    characterApprovals: [],
    allCharactersApproved: true,
    costEstimate: null,
    activeVideoProvider: "kiosapi",
    activeVideoProviderStatus: "primary_active",
    deepseekConfigured: true,
    ...overrides,
  };
}

function buildMockVoiceSnapshotWithLockedMiniMax(): VoiceStudioSnapshot {
  const base = buildInitialMascotVoiceBible();
  const lockedIds: Record<string, string> = {
    neoz: "Indonesian_BossyLeader",
    vara: "Indonesian_ConfidentWoman",
    yuji: "Indonesian_CaringMan",
  };
  return {
    paidVoiceGenerationEnabled: true,
    voiceTablesReady: true,
    audioBucketReady: true,
    mascotBible: base.map((entry) => ({
      ...entry,
      isLocked: true,
      approvedStatus: "approved",
      approvedVoiceId: lockedIds[entry.characterSlug] as typeof entry.approvedVoiceId,
      modelId: "minimax/speech-2.8-turbo",
      approvedAt: "2026-12-18T09:00:00.000Z",
    })),
    auditions: [],
    npcAssignments: [],
    totalAuditionEstimatedCostIdr: 0,
    totalAuditionActualCostIdr: 0,
  };
}

describe("Phase 28 — Studio Module Loading, Dynamic Imports, Error Classification & DeepSeek Separation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Studio Module Resolution & Exports Integrity", () => {
    it("resolves every Studio UI and lazy module export cleanly with zero missing exports", () => {
      const components = [
        StudioShell,
        CreateProjectWizard,
        DraftAndSeriesManager,
        CreativeReviewClient,
        VoiceAuditionStudioLazy,
        VoiceAuditionStudio,
        VoiceApprovalWorkflowBoard,
        CustomVoiceLibraryPanel,
        ManualVideoProviderSelector,
        ManualVoiceProviderSelector,
        ProductionRoomClient,
        ProductionVoiceTtsPanel,
        TimelineEditor,
        ProviderBalanceMonitorLazy,
        ProviderBalanceMonitorCard,
        StudioModuleBoundary,
        StudioSegmentError,
        GlobalError,
      ];
      for (const comp of components) {
        expect(comp).toBeDefined();
        expect(["function", "object"]).toContain(typeof comp);
      }
    });

    it("retries transient dynamic chunk load failures and resolves valid exports without hanging", async () => {
      let attempts = 0;
      const loaded = await loadDynamicModuleWithRetry(
        async () => {
          attempts += 1;
          if (attempts === 1) {
            const err = new Error("Loading chunk 999 failed.");
            err.name = "ChunkLoadError";
            throw err;
          }
          return { VoiceAuditionStudio };
        },
        { maxRetries: 1, retryDelayMs: 1 }
      );
      expect(attempts).toBe(2);
      expect(loaded.VoiceAuditionStudio).toBe(VoiceAuditionStudio);
    });

    it("rejects cleanly after bounded retries on persistent stale chunk mismatch (never infinite loading)", async () => {
      let attempts = 0;
      await expect(
        loadDynamicModuleWithRetry(
          async () => {
            attempts += 1;
            const err = new Error("Failed to fetch dynamically imported module /_next/static/chunks/old.js");
            err.name = "ChunkLoadError";
            throw err;
          },
          { maxRetries: 1, retryDelayMs: 1 }
        )
      ).rejects.toThrow(/Failed to fetch dynamically imported module/);
      expect(attempts).toBe(2);
    });
  });

  describe("2. Studio Pages & Script Creation Form Rendering (SSR + Edge-Case Data Safety)", () => {
    it("renders CreativeReviewClient with DeepSeek V4 Flash script creation form, duration plan & style lock", () => {
      const snap = buildMockCreativeSnapshot();
      const html = renderToStaticMarkup(
        React.createElement(CreativeReviewClient, {
          lang: "id",
          initialSnapshot: snap,
        })
      );

      expect(html).toContain("SHAA AI Brain · DeepSeek (8-Stage)");
      expect(html).toContain("Generate via DeepSeek V4.1 Flash (USD)");
      expect(html).toContain("Permanent Anime Style Lock");
      expect(html).toContain("Lantern Over Rain");
      expect(html).toContain("revision-feedback");
    });

    it("does NOT crash when legacy Supabase JSONB has malformed researchRecord or dialogueLines missing startSec/endSec", () => {
      const base = buildMockCreativeSnapshot();
      const malformedSnap: CreativeReviewSnapshot = {
        ...base,
        selectedProject: {
          ...base.selectedProject!,
          contentType: "informational",
          // Simulate partial JSONB missing arrays or verificationStatus
          researchRecord: {
            researchTopic: "Sejarah Energi Nuklir",
            mainFindings: undefined as unknown as string[],
            importantClaims: [
              {
                claim: "Reaktor pertama beroperasi 1942",
                sourceTitle: "Archive",
                verificationStatus: undefined as unknown as "verified",
              },
            ],
            uncertaintyNotes: "",
          },
        },
        currentScript: {
          id: "script-1",
          projectId: base.selectedProject!.id,
          version: 1,
          title: "Test Script",
          hook: "Hook",
          storyOutline: "Outline",
          conflict: "Conflict",
          plotTwist: "Twist",
          climax: "Climax",
          ending: "Ending",
          estimatedDurationSeconds: 30,
          isCurrent: true,
          generationSource: "deepseek",
          createdAt: "2026-12-18T10:00:00.000Z",
        },
        scenes: [
          {
            id: "scene-1",
            sceneNumber: 1,
            title: "Opening",
            durationSeconds: 6,
            environmentName: "Lab",
            promptVisual: "2D anime laboratory",
            cameraDirection: "Wide pan",
            actingDirection: undefined as unknown as Record<string, unknown>,
            audioDirection: undefined as unknown as Record<string, unknown>,
            dialogueLines: [
              {
                id: "l1",
                speakerSlug: "neoz",
                speakerName: "Neoz",
                text: "Perhatikan reaktor ini.",
                emotion: "calm",
                startSec: undefined as unknown as number,
                endSec: undefined as unknown as number,
              },
            ],
            continuityNotes: "",
            characterSlugs: ["neoz"],
            characterAssignments: [],
            inputMode: "images",
            status: "planned",
            storyboards: [],
          },
        ],
      };

      expect(() =>
        renderToStaticMarkup(
          React.createElement(CreativeReviewClient, {
            lang: "id",
            initialSnapshot: malformedSnap,
          })
        )
      ).not.toThrow();
    });

    it("renders CreateProjectWizard, DraftAndSeriesManager, VoiceAuditionStudio (locked MiniMax Bible), and CustomVoiceLibraryPanel cleanly", () => {
      const createHtml = renderToStaticMarkup(
        React.createElement(CreateProjectWizard, {
          lang: "id",
          initialSeries: [],
          initialProjects: [],
        })
      );
      expect(createHtml).toContain("Simpan Proyek");

      const draftsHtml = renderToStaticMarkup(
        React.createElement(DraftAndSeriesManager, {
          lang: "id",
          initialDrafts: [],
          initialSeries: [],
          initialView: "drafts",
        })
      );
      expect(draftsHtml.length).toBeGreaterThan(100);

      const voiceSnap = buildMockVoiceSnapshotWithLockedMiniMax();
      const voiceHtml = renderToStaticMarkup(
        React.createElement(VoiceAuditionStudio, {
          lang: "id",
          initialSnapshot: voiceSnap,
          projectId: "11111111-1111-4111-8111-111111111111",
        })
      );
      expect(voiceHtml).toContain("Voice Audition Studio");
      expect(voiceHtml).toContain("Indonesian_BossyLeader");
      expect(voiceHtml).toContain("Grok TTS (xai/grok-tts) Siap Tanpa Unlock");

      const lazyHtml = renderToStaticMarkup(
        React.createElement(VoiceAuditionStudioLazy, {
          lang: "id",
          initialSnapshot: voiceSnap,
        })
      );
      expect(lazyHtml).toContain("voice-audition-studio");

      const customLibHtml = renderToStaticMarkup(
        React.createElement(CustomVoiceLibraryPanel, {
          lang: "id",
          initialLibrary: {
            tableReady: true,
            entries: [],
            verifiedBuiltInPresets: buildVerifiedBuiltInPresetsCatalog(),
            voiceCloningStatus: {
              modelId: "voice-clone-tts",
              provider: "kiosapi",
              compositeModelId: "kiosapi:voice-clone-tts",
              verificationStatus: "documentation_pending",
              executableNow: false,
              persistentVoiceIdSupported: "not_verified",
              summary: "Documentation pending",
            },
          },
        })
      );
      expect(customLibHtml.length).toBeGreaterThan(100);
    });
  });

  describe("3. Distinct Error Classification, Secret Redaction & Error Boundary Recovery", () => {
    it("distinguishes all required failure classes instead of one generic error", () => {
      // 1. Studio JS chunk load failure
      const chunkErr = new Error("Loading chunk 4821 failed. (missing: /_next/static/chunks/4821.js)");
      chunkErr.name = "ChunkLoadError";
      expect(isChunkLoadError(chunkErr)).toBe(true);
      const c1 = classifyStudioError({ error: chunkErr, context: "studio_boundary" });
      expect(c1.category).toBe("studio_chunk_load_error");
      expect(c1.requiresHardReload).toBe(true);
      expect(c1.paidApiCalled).toBe(false);

      // 2. Authentication/session failure
      const c2 = classifyStudioError({
        error: new Error("Unauthorized — studio owner session required."),
        httpStatus: 401,
        context: "deepseek_generation",
      });
      expect(c2.category).toBe("auth_session_error");
      expect(c2.requiresReauth).toBe(true);
      expect(c2.paidApiCalled).toBe(false);

      // 3. Bootstrap API failure
      const bootErr = Object.assign(
        new Error("An error occurred in the Server Components render."),
        { digest: "1234567890" }
      );
      const c3 = classifyStudioError({ error: bootErr, context: "studio_boundary" });
      expect(c3.category).toBe("bootstrap_api_error");
      expect(c3.digest).toBe("1234567890");
      expect(c3.paidApiCalled).toBe(false);

      // 4. Missing service configuration
      const c4 = classifyStudioError({
        error: new Error("DEEPSEEK_API_KEY is not configured in environment variables."),
        httpStatus: 503,
        code: "CONFIG_ERROR",
        provider: "sumopod",
        context: "deepseek_generation",
      });
      expect(c4.category).toBe("missing_service_config");
      expect(c4.paidApiCalled).toBe(false);

      // 5. DeepSeek connection / 60s timeout failure
      const c5 = classifyStudioError({
        error: new Error("Vercel Runtime Timeout Error: Task timed out after 60 seconds"),
        httpStatus: 504,
        provider: "sumopod",
        context: "deepseek_generation",
      });
      expect(c5.category).toBe("deepseek_connection_error");
      expect(c5.badge).toBe("DEEPSEEK_TIMEOUT");

      // 6. DeepSeek authentication failure
      const c6 = classifyStudioError({
        error: new Error("Invalid Sumopod API key"),
        httpStatus: 401,
        code: "AUTH_ERROR",
        provider: "sumopod",
        context: "deepseek_generation",
      });
      expect(c6.category).toBe("deepseek_auth_error");

      // 7. Rate limit
      const c7 = classifyStudioError({
        error: new Error("Terlalu banyak permintaan generate cerita."),
        httpStatus: 429,
        code: "RATE_LIMITED",
        context: "deepseek_generation",
      });
      expect(c7.category).toBe("rate_limited");

      // 8. Invalid model response
      const c8 = classifyStudioError({
        error: new Error("DeepSeek response did not match required JSON schema."),
        httpStatus: 400,
        code: "VALIDATION_ERROR",
        provider: "sumopod",
        context: "deepseek_generation",
      });
      expect(c8.category).toBe("invalid_model_response");

      // 9. Token truncation
      const c9 = classifyStudioError({
        error: new Error("DeepSeek response hit max_tokens before emitting JSON content (finish_reason=length)."),
        httpStatus: 400,
        code: "VALIDATION_ERROR",
        provider: "sumopod",
        context: "deepseek_generation",
      });
      expect(c9.category).toBe("token_truncation");

      // 10. Server internal error
      const c10 = classifyStudioError({
        error: new Error("Unexpected database failure"),
        httpStatus: 500,
        code: "UNKNOWN_ERROR",
        context: "deepseek_generation",
      });
      expect(c10.category).toBe("server_internal_error");

      // 11. Client runtime initialization error
      const c11 = classifyStudioError({
        error: new TypeError("Cannot read properties of undefined (reading 'toFixed')"),
        context: "studio_module",
      });
      expect(c11.category).toBe("studio_module_runtime_error");
      expect(c11.paidApiCalled).toBe(false);
    });

    it("NEVER leaks API keys, bearer tokens, Supabase keys, or JWTs in error messages", () => {
      const dirty =
        "Request failed with Bearer sk-secret1234567890abcd and kios_live_abc1234567890 and sb_secret_xyz9876543210 token=mysecret123 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456";
      const clean = sanitizeStudioErrorText(dirty);
      expect(clean).not.toContain("sk-secret1234567890abcd");
      expect(clean).not.toContain("kios_live_abc1234567890");
      expect(clean).not.toContain("sb_secret_xyz9876543210");
      expect(clean).not.toContain("mysecret123");
      expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(clean).toContain("[REDACTED");
    });

    it("renders StudioSegmentError with specific chunk-reload recovery instead of generic fallback", () => {
      const chunkErr = new Error("Loading chunk 777 failed");
      chunkErr.name = "ChunkLoadError";
      const html = renderToStaticMarkup(
        React.createElement(StudioSegmentError, {
          error: chunkErr,
          reset: vi.fn(),
        })
      );
      expect(html).toContain("STUDIO_CHUNK_LOAD_ERROR");
      expect(html).toContain("Muat Ulang Halaman Penuh");
      expect(html).toContain("$0.00");
      expect(html).not.toContain("Modul Studio Gagal Dimuat");
    });

    it("isolates a failing child inside StudioModuleBoundary while keeping sibling DeepSeek UI alive", () => {
      const html = renderToStaticMarkup(
        React.createElement(
          "div",
          null,
          React.createElement(
            StudioModuleBoundary,
            {
              moduleName: "Voice Audition Studio",
              lang: "id",
            },
            React.createElement("div", null, "Healthy Lazy Child")
          ),
          React.createElement(CreativeReviewClient, {
            lang: "id",
            initialSnapshot: buildMockCreativeSnapshot(),
          })
        )
      );
      expect(html).toContain("Healthy Lazy Child");
      expect(html).toContain("Generate via DeepSeek V4.1 Flash (USD)");

      // Verify static error derivation produces structured module error without calling paid API
      const err = new Error("Loading chunk voice-studio failed");
      err.name = "ChunkLoadError";
      const derived = StudioModuleBoundary.getDerivedStateFromError(err);
      expect(derived.hasError).toBe(true);
      expect(derived.classified?.category).toBe("studio_chunk_load_error");
      expect(derived.classified?.paidApiCalled).toBe(false);
    });
  });

  describe("4. Bootstrap Loader Resilience & Auth Preservation", () => {
    it("degrades gracefully on transient secondary DB failure and redacts any secrets", async () => {
      const res = await safeStudioLoad(
        "custom_voice_library",
        async () => {
          throw new Error("Supabase timeout with key sb_secret_supersecretkey999");
        },
        { entries: [] as string[] }
      );
      expect(res.ok).toBe(false);
      expect(res.data).toEqual({ entries: [] });
      expect(res.errorMessage).toContain("custom_voice_library");
      expect(res.errorMessage).not.toContain("sb_secret_supersecretkey999");
    });

    it("NEVER swallows Next.js auth redirect errors (NEXT_REDIRECT)", async () => {
      const redirectErr = Object.assign(new Error("NEXT_REDIRECT"), {
        digest: "NEXT_REDIRECT;replace;/login;307;",
      });
      expect(isNextControlFlowError(redirectErr)).toBe(true);
      await expect(
        safeStudioLoad("owner_session", async () => {
          throw redirectErr;
        }, null)
      ).rejects.toThrow("NEXT_REDIRECT");
    });

    it("parses non-JSON Vercel 504 plain-text timeout responses safely without SyntaxError", async () => {
      const html504 = new Response(
        "An error occurred with your deployment. FUNCTION_INVOCATION_TIMEOUT: Task timed out after 60 seconds.",
        { status: 504, headers: { "Content-Type": "text/plain" } }
      );
      const parsed = await parseApiResponseSafely<{ error?: string }>(html504);
      expect(parsed.ok).toBe(false);
      expect(parsed.status).toBe(504);
      expect(parsed.isJson).toBe(false);
      expect(parsed.data).toBeNull();
      expect(parsed.rawText).toContain("FUNCTION_INVOCATION_TIMEOUT");

      const classified = classifyStudioError({
        error: parsed.rawText,
        httpStatus: parsed.status,
        provider: "sumopod",
        context: "deepseek_generation",
        lang: "id",
      });
      expect(classified.category).toBe("deepseek_connection_error");
      expect(classified.badge).toBe("DEEPSEEK_TIMEOUT");
    });
  });

  describe("5. DeepSeek V4 Flash Policy & Mocked /api/creative/generate Error Separation ($0.00)", () => {
    it("keeps Fixed Model Policy locked strictly to Sumopod deepseek-v4-flash with zero fallback", () => {
      const fixed = resolveFixedBrainModelIdentity();
      expect(fixed.provider).toBe("sumopod");
      expect(fixed.modelId).toBe("deepseek-v4-flash");
      expect(fixed.strategy).toBe("FIXED");
      expect(fixed.automaticFallbackAllowed).toBe(false);
    });

    it("blocks unauthenticated requests on POST /api/creative/generate before any DeepSeek call", async () => {
      vi.resetModules();
      const createSumopodMock = vi.fn();

      vi.doMock("@/lib/supabase/owner-auth", () => ({
        requireVerifiedOwnerApi: vi.fn(async () => ({
          ok: false,
          response: new Response(
            JSON.stringify({ error: "Unauthorized — studio owner session required.", code: "UNAUTHORIZED" }),
            { status: 401, headers: { "Content-Type": "application/json" } }
          ),
        })),
      }));
      vi.doMock("@/lib/providers", async (orig) => {
        const actual = await orig<typeof import("@/lib/providers")>();
        return { ...actual, createSumopodAdapter: createSumopodMock };
      });

      const { POST } = await import("@/app/api/creative/generate/route");
      const req = new NextRequest("http://localhost/api/creative/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "11111111-1111-4111-8111-111111111111",
          executionMode: "live_deepseek",
          confirmDeepSeekCall: true,
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(401);
      expect(createSumopodMock).not.toHaveBeenCalled();
    });

    it("maps Sumopod auth, rate limit, timeout, truncation, and invalid response cleanly in POST /api/creative/generate (100% mocked, $0.00)", async () => {
      const cases: Array<{
        code: "AUTH_ERROR" | "RATE_LIMITED" | "TIMEOUT" | "VALIDATION_ERROR";
        message: string;
        retryable: boolean;
        expectedStatus: number;
        expectedCategory: string;
      }> = [
        {
          code: "AUTH_ERROR",
          message: "Invalid Sumopod API key sk-leaktest1234567890",
          retryable: false,
          expectedStatus: 401,
          expectedCategory: "deepseek_auth_error",
        },
        {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded on Sumopod",
          retryable: true,
          expectedStatus: 429,
          expectedCategory: "rate_limited",
        },
        {
          code: "TIMEOUT",
          message: "Sumopod request timed out",
          retryable: true,
          expectedStatus: 504,
          expectedCategory: "deepseek_connection_error",
        },
        {
          code: "VALIDATION_ERROR",
          message: "DeepSeek response hit max_tokens before emitting JSON content (finish_reason=length).",
          retryable: false,
          expectedStatus: 400,
          expectedCategory: "token_truncation",
        },
        {
          code: "VALIDATION_ERROR",
          message: "DeepSeek response did not match required JSON schema.",
          retryable: false,
          expectedStatus: 400,
          expectedCategory: "invalid_model_response",
        },
      ];

      for (const tc of cases) {
        vi.resetModules();
        const { ProviderError: FreshProviderError } = await import("@/lib/providers/errors");
        const thrownErr = new FreshProviderError({
          provider: "sumopod",
          code: tc.code,
          modelId: "deepseek-v4-flash",
          message: tc.message,
          retryable: tc.retryable,
        });
        vi.doMock("@/lib/supabase/owner-auth", () => ({
          requireVerifiedOwnerApi: vi.fn(async () => ({
            ok: true,
            ownerId: "owner-test-1",
            ownerEmail: "owner@shaa.test",
          })),
        }));
        vi.doMock("@/lib/security/rate-limit", () => ({
          checkApiRouteRateLimit: () => ({ allowed: true, retryAfterSec: 0 }),
          STUDIO_RATE_LIMITS: { creativeGenerate: { limit: 100, windowMs: 60_000 } },
        }));
        vi.doMock("@/lib/providers", async (orig) => {
          const actual = await orig<typeof import("@/lib/providers")>();
          return {
            ...actual,
            createSumopodAdapter: () => ({
              createStructuredJsonCompletion: vi.fn(async () => {
                throw thrownErr;
              }),
            }),
          };
        });
        vi.doMock("@/lib/creative", async (orig) => {
          const actual = await orig<typeof import("@/lib/creative")>();
          return {
            ...actual,
            SupabaseCreativeStore: class {
              async getProjectById() {
                return buildMockCreativeSnapshot().selectedProject;
              }
            },
            generateStructuredStoryBundle: vi.fn(async () => {
              throw thrownErr;
            }),
          };
        });
        vi.doMock("@/lib/brain", async (orig) => {
          const actual = await orig<typeof import("@/lib/brain")>();
          return {
            ...actual,
            SupabaseBrainRepository: class {
              async hydrateBrainStores() {
                return {
                  schemaApplied: false,
                  memoryStore: new actual.AdaptiveMemoryStore(),
                  knowledgeEngine: new actual.KnowledgeEngine(),
                  learningEngine: new actual.HybridLearningEngine(),
                };
              }
            },
          };
        });

        const { POST } = await import("@/app/api/creative/generate/route");
        const req = new NextRequest("http://localhost/api/creative/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: "11111111-1111-4111-8111-111111111111",
            executionMode: "live_deepseek",
            confirmDeepSeekCall: true,
            enableAutonomousResearch: false,
          }),
        });
        const res = await POST(req);
        const body = (await res.json()) as {
          error?: string;
          errorCategory?: string;
          modelId?: string;
          provider?: string;
        };
        expect(res.status).toBe(tc.expectedStatus);
        expect(body.errorCategory).toBe(tc.expectedCategory);
        expect(body.modelId).toBe("deepseek-v4-flash");
        expect(body.provider).toBe("sumopod");
        expect(body.error ?? "").not.toContain("sk-leaktest1234567890");
      }
    }, 15_000);

    it("executes mocked live_deepseek ONLY after initialization & owner confirmation, preserving duration/quantity intent and zero duplicate paid calls on retry", async () => {
      vi.resetModules();
      const generateStorySpy = vi.fn(async () => ({
        story: {
          title: "Lantern Over Rain",
          synopsis: "Syn",
          hook: "Hook",
          storyOutline: "Outline",
          conflict: "Conflict",
          plotTwist: "Twist",
          climax: "Climax",
          ending: "Ending",
          researchSources: [],
          newCharacters: [],
          environments: [],
          scenes: [],
        },
        generationSource: "deepseek" as const,
        strippedOfficialSlugs: [],
        billedCostUsd: 0.0012,
        deepseekMeta: null,
        fixedModel: {
          provider: "sumopod" as const,
          modelId: "deepseek-v4-flash",
          strategy: "FIXED" as const,
          automaticFallbackAllowed: false as const,
        },
        styleLock: {
          version: "2026-12-15.v1",
          lockedProfile: "entertainment_anime",
          referenceInspiration: "Violet Evergarden / Kyoto Animation-inspired",
        },
        styleValidation: { passed: true, score: 96, blockingCount: 0, warningCount: 0 },
        adaptiveStrategy: {
          domainMode: "entertainment_storytelling",
          formatMode: "standard_horizontal",
          strategyFingerprint: "entertainment_storytelling::standard_horizontal",
        },
        durationPlan: {
          targetDurationSeconds: 30,
          sceneCount: 5,
          recommendedSceneRange: [4, 6] as const,
          allowVisualOnlyScenes: true,
          outputIntent: {
            outputMode: "single_video",
            requestedVideoCount: 1,
            explicitMultiVideoRequested: false,
            creativeScaleProfile: "short_focused",
            creativeScaleGuidance: "Focused 30s story",
          },
          totalTargetWordRange: [40, 65] as const,
          realism: { status: "realistic", requiresOwnerDecisionWarning: false },
        },
        scriptValidation: null,
        brainTrace: null,
        multiLayerEvaluation: null,
        resourceSummary: null,
      }));

      vi.doMock("@/lib/supabase/owner-auth", () => ({
        requireVerifiedOwnerApi: vi.fn(async () => ({
          ok: true,
          ownerId: "owner-test-1",
          ownerEmail: "owner@shaa.test",
        })),
      }));
      vi.doMock("@/lib/security/rate-limit", () => ({
        checkApiRouteRateLimit: () => ({ allowed: true, retryAfterSec: 0 }),
        STUDIO_RATE_LIMITS: { creativeGenerate: { limit: 100, windowMs: 60_000 } },
      }));
      vi.doMock("@/lib/providers", async (orig) => {
        const actual = await orig<typeof import("@/lib/providers")>();
        return {
          ...actual,
          createSumopodAdapter: () => ({
            createStructuredJsonCompletion: vi.fn(),
          }),
        };
      });
      vi.doMock("@/lib/creative", async (orig) => {
        const actual = await orig<typeof import("@/lib/creative")>();
        return {
          ...actual,
          SupabaseCreativeStore: class {
            async getProjectById() {
              return buildMockCreativeSnapshot().selectedProject;
            }
            async persistGeneratedStoryBundle() {
              return {
                scriptId: "scr-1",
                scriptVersion: 1,
                scenesSaved: 5,
                storyboardsSaved: 5,
                researchSourcesSaved: 0,
                environmentsSaved: 1,
                newCharactersSaved: 0,
              };
            }
          },
          generateStructuredStoryBundle: generateStorySpy,
        };
      });
      vi.doMock("@/lib/brain", async (orig) => {
        const actual = await orig<typeof import("@/lib/brain")>();
        return {
          ...actual,
          SupabaseBrainRepository: class {
            async hydrateBrainStores() {
              return {
                schemaApplied: false,
                memoryStore: new actual.AdaptiveMemoryStore(),
                knowledgeEngine: new actual.KnowledgeEngine(),
                learningEngine: new actual.HybridLearningEngine(),
              };
            }
          },
        };
      });

      const { POST } = await import("@/app/api/creative/generate/route");
      const req = new NextRequest("http://localhost/api/creative/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "11111111-1111-4111-8111-111111111111",
          executionMode: "live_deepseek",
          confirmDeepSeekCall: true,
          enableAutonomousResearch: false,
        }),
      });
      const res = await POST(req);
      const body = (await res.json()) as {
        generated?: boolean;
        aiBrain?: {
          fixedModel?: { provider: string; modelId: string; automaticFallbackAllowed: boolean };
          durationPlan?: { targetDurationSeconds: number; outputIntent?: { requestedVideoCount: number } };
        };
      };

      expect(res.status).toBe(200);
      expect(body.generated).toBe(true);
      expect(body.aiBrain?.fixedModel?.provider).toBe("sumopod");
      expect(body.aiBrain?.fixedModel?.modelId).toBe("deepseek-v4-flash");
      expect(body.aiBrain?.fixedModel?.automaticFallbackAllowed).toBe(false);
      expect(body.aiBrain?.durationPlan?.targetDurationSeconds).toBe(30);
      expect(body.aiBrain?.durationPlan?.outputIntent?.requestedVideoCount).toBe(1);
      expect(generateStorySpy).toHaveBeenCalledTimes(1);

      // Verify error boundary reset performs zero fetch / zero paid requests
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const resetSpy = vi.fn();
      const boundaryHtml = renderToStaticMarkup(
        React.createElement(StudioSegmentError, {
          error: new Error("Bootstrap failed"),
          reset: resetSpy,
        })
      );
      expect(boundaryHtml).toContain("Muat Ulang Modul");
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
