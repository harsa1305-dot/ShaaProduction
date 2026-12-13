import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPaidVideoGenerationEnabled,
  isPaidVoiceGenerationEnabled,
  PAID_VIDEO_GENERATION_ENABLED,
  PAID_VOICE_GENERATION_ENABLED,
} from "@/lib/production/types";

const mockRequireVerifiedOwnerApi = vi.fn();
const mockPollInFlightClips = vi.fn();
const mockPrepareSubtitlesAndEnqueueAssembly = vi.fn();
const mockLoadAssemblyContextForRun = vi.fn();

vi.mock("@/lib/supabase/owner-auth", () => ({
  requireVerifiedOwnerApi: (...args: unknown[]) => mockRequireVerifiedOwnerApi(...args),
}));

vi.mock("@/lib/production/assembly-context", () => ({
  loadAssemblyContextForRun: (...args: unknown[]) => mockLoadAssemblyContextForRun(...args),
}));

vi.mock("@/lib/production/production-repository", () => ({
  createServerProductionOrchestrator: () => ({
    pollInFlightClips: (...args: unknown[]) => mockPollInFlightClips(...args),
    prepareSubtitlesAndEnqueueAssembly: (...args: unknown[]) =>
      mockPrepareSubtitlesAndEnqueueAssembly(...args),
  }),
}));

import { POST } from "@/app/api/production/poll/route";

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const RUN_ID = "00000000-0000-4000-8000-000000000099";

function req(body: unknown, raw?: string) {
  return new NextRequest("http://localhost/api/production/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
}

describe("POST /api/production/poll — owner-only free task polling, auto-assembly & runtime fail-closed paid gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: true,
      ownerId: OWNER_ID,
      email: "owner@shaaproduction.local",
    });
    mockLoadAssemblyContextForRun.mockResolvedValue({
      audioPaths: [{ kind: "voice", bucket: "audio", path: `${OWNER_ID}/vo.mp3` }],
      visualProfile: null,
      motionConfig: { mode: "auto_smart" },
      informationalSelection: null,
    });
    mockPrepareSubtitlesAndEnqueueAssembly.mockResolvedValue({
      subtitleStoragePath: `${OWNER_ID}/${RUN_ID}/episode.ass`,
      subtitleCueCount: 2,
      assemblyJob: { id: "job-asm-1" },
      created: true,
    });
    mockPollInFlightClips.mockResolvedValue({
      runId: RUN_ID,
      polled: 2,
      completed: 2,
      stillRunning: 0,
      failed: 0,
      allClipsCompleted: true,
      readyForAssembly: true,
      clips: [],
    });
  });

  it("rejects unauthenticated callers before touching the orchestrator", async () => {
    mockRequireVerifiedOwnerApi.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    });
    const res = await POST(req({ productionRunId: RUN_ID }));
    expect(res.status).toBe(401);
    expect(mockPollInFlightClips).not.toHaveBeenCalled();
  });

  it("validates payload strictly (bad JSON, bad UUID, extra keys, client-supplied user_id)", async () => {
    expect((await POST(req(null, "{not-json"))).status).toBe(400);
    expect((await POST(req({ productionRunId: "nope" }))).status).toBe(400);
    expect((await POST(req({ productionRunId: RUN_ID, extra: 1 }))).status).toBe(400);
    expect((await POST(req({ productionRunId: RUN_ID, user_id: OWNER_ID }))).status).toBe(400);
    expect(mockPollInFlightClips).not.toHaveBeenCalled();
  });

  it("polls with the server-verified owner id and automatically enqueues FFmpeg assembly once all clips finish", async () => {
    const res = await POST(req({ productionRunId: RUN_ID }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const json = (await res.json()) as {
      allClipsCompleted: boolean;
      polled: number;
      assemblyAutoEnqueued: boolean;
      assemblyCreated: boolean;
      assemblyJobId: string | null;
      subtitleStoragePath: string | null;
      assemblyError: string | null;
    };
    expect(json.allClipsCompleted).toBe(true);
    expect(json.polled).toBe(2);
    expect(json.assemblyAutoEnqueued).toBe(true);
    expect(json.assemblyCreated).toBe(true);
    expect(json.assemblyJobId).toBe("job-asm-1");
    expect(json.subtitleStoragePath).toContain("episode.ass");
    expect(json.assemblyError).toBeNull();
    expect(mockPollInFlightClips).toHaveBeenCalledTimes(1);
    expect(mockLoadAssemblyContextForRun).toHaveBeenCalledWith(OWNER_ID, RUN_ID);
    expect(mockPrepareSubtitlesAndEnqueueAssembly).toHaveBeenCalledTimes(1);
  });

  it("skips auto-assembly while clips are still running or when autoEnqueueAssembly is false", async () => {
    mockPollInFlightClips.mockResolvedValueOnce({
      runId: RUN_ID,
      polled: 1,
      completed: 1,
      stillRunning: 1,
      failed: 0,
      allClipsCompleted: false,
      readyForAssembly: false,
      clips: [],
    });
    const r1 = await POST(req({ productionRunId: RUN_ID }));
    expect(r1.status).toBe(200);
    expect(mockPrepareSubtitlesAndEnqueueAssembly).not.toHaveBeenCalled();

    const r2 = await POST(req({ productionRunId: RUN_ID, autoEnqueueAssembly: false }));
    expect(r2.status).toBe(200);
    expect(mockPrepareSubtitlesAndEnqueueAssembly).not.toHaveBeenCalled();
  });

  it("never exposes a paid-submission path (route must not import dispatch/submit APIs)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src", "app", "api", "production", "poll", "route.ts"),
      "utf8"
    );
    expect(src).not.toMatch(/dispatchClips|submitVideoJob|createVideoTask/);
  });

  it("keeps runtime paid generation gates strictly fail-closed by default and enabled only on exact 'true'", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
    expect(isPaidVideoGenerationEnabled({})).toBe(false);
    expect(isPaidVideoGenerationEnabled({ SHAA_ENABLE_PAID_VIDEO_GENERATION: "false" })).toBe(false);
    expect(isPaidVideoGenerationEnabled({ SHAA_ENABLE_PAID_VIDEO_GENERATION: "1" })).toBe(false);
    expect(isPaidVideoGenerationEnabled({ SHAA_ENABLE_PAID_VIDEO_GENERATION: "TRUE" })).toBe(false);
    expect(isPaidVideoGenerationEnabled({ SHAA_ENABLE_PAID_VIDEO_GENERATION: "true" })).toBe(true);

    expect(isPaidVoiceGenerationEnabled({})).toBe(false);
    expect(isPaidVoiceGenerationEnabled({ SHAA_ENABLE_PAID_VOICE_GENERATION: "yes" })).toBe(false);
    expect(isPaidVoiceGenerationEnabled({ SHAA_ENABLE_PAID_VOICE_GENERATION: "true" })).toBe(true);
  });
});
