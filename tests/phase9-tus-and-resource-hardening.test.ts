import crypto from "node:crypto";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  encodeTusMetadata,
  resolveSafeTusUploadUrl,
  TUS_CHUNK_SIZE_BYTES,
  TUS_PROTOCOL_VERSION,
  TUS_RESUMABLE_THRESHOLD_BYTES,
  TusUploadError,
  uploadFileViaTusResumable,
} from "@/lib/production/tus-upload";
import {
  computeFileSha256Stream,
  DEFAULT_RENDER_RAM_CRITICAL_BYTES,
  DEFAULT_RENDER_RAM_WARN_BYTES,
  ProductionWorkerRunner,
  startRenderRamMonitor,
  SupabaseWorkerQueue,
  type ClaimedAssemblyJob,
  type MediaAssembler,
  type WorkerQueuePort,
} from "@/lib/worker";
import type { ProductionStoragePort } from "@/lib/production/storage-service";
import { ProviderError } from "@/lib/providers/errors";

interface LoopbackTusSession {
  id: string;
  uploadLength: number;
  metadata: string;
  offset: number;
  chunks: Buffer[];
  headCount: number;
  patchCount: number;
}

/**
 * In-process loopback TUS v1.0.0 server (`127.0.0.1` ONLY — zero network, zero Supabase, $0.00).
 * Supports simulating mid-upload disconnects (503 / connection drop) and HTTP 413 payload limits.
 */
async function startLoopbackTusServer(options?: {
  failPatchNumber?: number;
  forceCreateStatus?: number;
}) {
  const sessions = new Map<string, LoopbackTusSession>();
  let totalPatchCalls = 0;
  let createCalls = 0;

  const server = http.createServer((req, res) => {
    const urlPath = req.url ?? "/";
    if (req.method === "POST" && urlPath === "/storage/v1/upload/resumable") {
      createCalls += 1;
      if (options?.forceCreateStatus) {
        res.statusCode = options.forceCreateStatus;
        res.end("Payload Too Large (simulated 50 MB Free Tier cap)");
        return;
      }
      const uploadLength = Number(req.headers["upload-length"] ?? 0);
      const metadata = String(req.headers["upload-metadata"] ?? "");
      const id = `tus-${createCalls}-${crypto.randomBytes(4).toString("hex")}`;
      sessions.set(id, {
        id,
        uploadLength,
        metadata,
        offset: 0,
        chunks: [],
        headCount: 0,
        patchCount: 0,
      });
      res.statusCode = 201;
      res.setHeader("Tus-Resumable", "1.0.0");
      res.setHeader("Location", `/storage/v1/upload/resumable/${id}`);
      res.setHeader("Upload-Offset", "0");
      res.end();
      return;
    }

    const match = urlPath.match(/^\/storage\/v1\/upload\/resumable\/([A-Za-z0-9_-]+)$/);
    if (!match) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }
    const session = sessions.get(match[1]!);
    if (!session) {
      res.statusCode = 404;
      res.end("Session Not Found");
      return;
    }

    if (req.method === "HEAD") {
      session.headCount += 1;
      res.statusCode = 200;
      res.setHeader("Tus-Resumable", "1.0.0");
      res.setHeader("Upload-Offset", String(session.offset));
      res.setHeader("Upload-Length", String(session.uploadLength));
      res.end();
      return;
    }

    if (req.method === "PATCH") {
      totalPatchCalls += 1;
      session.patchCount += 1;
      const bodyParts: Buffer[] = [];
      req.on("data", (c: Buffer) => bodyParts.push(c));
      req.on("end", () => {
        if (options?.failPatchNumber && totalPatchCalls === options.failPatchNumber) {
          res.statusCode = 503;
          res.end("Simulated transient mid-upload disconnect");
          return;
        }
        const incomingOffset = Number(req.headers["upload-offset"] ?? -1);
        if (incomingOffset !== session.offset) {
          res.statusCode = 409;
          res.setHeader("Upload-Offset", String(session.offset));
          res.end("Offset Conflict");
          return;
        }
        const chunk = Buffer.concat(bodyParts);
        session.chunks.push(chunk);
        session.offset += chunk.byteLength;
        res.statusCode = 204;
        res.setHeader("Tus-Resumable", "1.0.0");
        res.setHeader("Upload-Offset", String(session.offset));
        res.end();
      });
      return;
    }

    res.statusCode = 405;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    sessions,
    getStats: () => ({ createCalls, totalPatchCalls }),
    getAssembledBytes: (sessionId: string) => {
      const s = sessions.get(sessionId);
      return s ? Buffer.concat(s.chunks) : null;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Prioritas 2 & 3 — 6 MiB TUS Resumable Upload & Live In-Render RAM Monitor", () => {
  it("1. enforces official 6 MiB TUS chunk/threshold parity and rejects cross-origin Location credential leakage", async () => {
    const mjsTus = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "lib", "tus-upload.mjs")).href
    )) as {
      TUS_PROTOCOL_VERSION: string;
      TUS_CHUNK_SIZE_BYTES: number;
      TUS_RESUMABLE_THRESHOLD_BYTES: number;
      encodeTusMetadata: (entries: Record<string, string>) => string;
      resolveSafeTusUploadUrl: (endpoint: string, loc: string) => string;
    };

    expect(TUS_PROTOCOL_VERSION).toBe("1.0.0");
    expect(TUS_CHUNK_SIZE_BYTES).toBe(6 * 1024 * 1024);
    expect(TUS_RESUMABLE_THRESHOLD_BYTES).toBe(6 * 1024 * 1024);
    expect(mjsTus.TUS_PROTOCOL_VERSION).toBe(TUS_PROTOCOL_VERSION);
    expect(mjsTus.TUS_CHUNK_SIZE_BYTES).toBe(TUS_CHUNK_SIZE_BYTES);
    expect(mjsTus.TUS_RESUMABLE_THRESHOLD_BYTES).toBe(TUS_RESUMABLE_THRESHOLD_BYTES);

    // Metadata encoding parity
    const metaArgs = { bucketName: "exports", objectName: "owner/ep1.mp4", contentType: "video/mp4" };
    expect(encodeTusMetadata(metaArgs)).toBe(mjsTus.encodeTusMetadata(metaArgs));

    // Same-origin & matching Supabase project storage subdomain allowed
    expect(
      resolveSafeTusUploadUrl(
        "https://abcxyz.supabase.co/storage/v1/upload/resumable",
        "https://abcxyz.storage.supabase.co/storage/v1/upload/resumable/sess-1"
      )
    ).toBe("https://abcxyz.storage.supabase.co/storage/v1/upload/resumable/sess-1");

    // Cross-origin untrusted redirect MUST be rejected in both TS & MJS!
    expect(() =>
      resolveSafeTusUploadUrl(
        "https://abcxyz.supabase.co/storage/v1/upload/resumable",
        "https://evil.example.com/steal-token"
      )
    ).toThrow(/Cross-origin TUS Location/i);
    expect(() =>
      mjsTus.resolveSafeTusUploadUrl(
        "https://abcxyz.supabase.co/storage/v1/upload/resumable",
        "https://evil.example.com/steal-token"
      )
    ).toThrow(/Cross-origin TUS Location/i);
  });

  it("2. resumes TUS chunked upload cleanly from exact server-confirmed Upload-Offset after mid-upload disconnect with bit-exact SHA-256", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-tus-resume-"));
    // Fail PATCH #3 (after 2 x 64 KB = 128 KB already uploaded!)
    const srv = await startLoopbackTusServer({ failPatchNumber: 3 });

    try {
      const sampleFile = path.join(tmpDir, "episode-10min-fixture.mp4");
      const totalBytes = 320 * 1024; // 5 chunks of 64 KiB
      const chunkSize = 64 * 1024;
      const payload = crypto.randomBytes(totalBytes);
      await fsp.writeFile(sampleFile, payload);
      const expectedSha256 = await computeFileSha256Stream(sampleFile);

      // Attempt 1: disconnects on chunk 3 with maxChunkRetries=0 -> throws TusUploadError with live uploadUrl + offset 128 KB!
      let capturedSessionUrl: string | null = null;
      let capturedOffset = 0;
      try {
        await uploadFileViaTusResumable({
          supabaseUrl: srv.baseUrl,
          apiKey: "sb_test_local_only_not_real",
          bucket: "exports",
          objectPath: "00000000-0000-4000-8000-000000000001/run-1/episode-final.mp4",
          localFilePath: sampleFile,
          contentType: "video/mp4",
          chunkSizeBytes: chunkSize,
          maxChunkRetries: 0,
          retryBaseDelayMs: 0,
          onSessionCreated: (url) => {
            capturedSessionUrl = url;
          },
        });
        expect.unreachable("Expected simulated disconnect on chunk 3");
      } catch (err) {
        expect(err).toBeInstanceOf(TusUploadError);
        const tusErr = err as TusUploadError;
        expect(tusErr.retryable).toBe(true);
        expect(tusErr.tusUploadUrl).toBe(capturedSessionUrl);
        expect(tusErr.lastConfirmedOffset).toBe(128 * 1024);
        capturedOffset = tusErr.lastConfirmedOffset;
      }

      // Local rendered file MUST still exist completely untouched!
      expect(fsSync.existsSync(sampleFile)).toBe(true);
      expect(capturedSessionUrl).toBeTruthy();
      expect(capturedOffset).toBe(128 * 1024);

      // Attempt 2: Resume via HEAD using capturedSessionUrl -> uploads ONLY remaining 3 chunks (128 KB -> 320 KB)!
      const resumed = await uploadFileViaTusResumable({
        supabaseUrl: srv.baseUrl,
        apiKey: "sb_test_local_only_not_real",
        bucket: "exports",
        objectPath: "00000000-0000-4000-8000-000000000001/run-1/episode-final.mp4",
        localFilePath: sampleFile,
        contentType: "video/mp4",
        chunkSizeBytes: chunkSize,
        resumeUploadUrl: capturedSessionUrl,
        maxChunkRetries: 1,
        retryBaseDelayMs: 0,
      });

      expect(resumed.completed).toBe(true);
      expect(resumed.uploadMode).toBe("tus_resumable");
      expect(resumed.resumedFromOffset).toBe(128 * 1024);
      expect(resumed.chunksUploaded).toBe(3);
      expect(resumed.fileSizeBytes).toBe(totalBytes);
      expect(srv.getStats().createCalls).toBe(1); // NEVER recreated a duplicate upload session!

      // Verify exact byte-for-byte integrity on server!
      const sessionId = capturedSessionUrl!.split("/").pop()!;
      const assembledOnServer = srv.getAssembledBytes(sessionId);
      expect(assembledOnServer).not.toBeNull();
      expect(assembledOnServer!.byteLength).toBe(totalBytes);
      const serverSha256 = crypto.createHash("sha256").update(assembledOnServer!).digest("hex");
      expect(serverSha256).toBe(expectedSha256);
    } finally {
      await srv.close();
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. proves standalone worker TUS resume across retry preserves local render on disconnect, skips re-render, and marks completed ONLY after full upload", async () => {
    const workerMod = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
    )) as {
      createSupabaseStorageAdapter: (
        client: unknown,
        tusOptions?: Record<string, unknown>
      ) => Record<string, unknown>;
      runWorkerTick: (opts: Record<string, unknown>) => Promise<{
        status: string;
        jobId: string | null;
        uploadMode?: string;
        resumedFromOffset?: number;
        preservedLocalOutputPath?: string | null;
        reusedPreservedRender?: boolean;
        errorCode?: string;
      }>;
    };

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-worker-tus-e2e-"));
    // Fail PATCH #2 so chunk 1 (64 KB) is confirmed, then worker fails & preserves MP4 + TUS URL
    const srv = await startLoopbackTusServer({ failPatchNumber: 2 });

    try {
      const ownerId = "00000000-0000-4000-8000-000000000001";
      const projectId = "00000000-0000-4000-8000-000000000010";
      const runId = "00000000-0000-4000-8000-000000000099";
      const mp4Payload = crypto.randomBytes(192 * 1024); // 3 chunks of 64 KiB
      const expectedSha = crypto.createHash("sha256").update(mp4Payload).digest("hex");

      let assembleCalls = 0;
      let completeCalls = 0;
      const jobState = {
        id: "job-tus-worker-1",
        userId: ownerId,
        projectId,
        episodeId: null,
        productionRunId: runId,
        jobType: "video_assembly",
        status: "queued",
        attemptCount: 0,
        maxAttempts: 3,
        leaseToken: "lease-tus-1",
        payload: {
          exportResolution: "1080p",
          nativeResolution: "2K",
          aspectRatio: "16:9",
          fps: 24,
          clips: [
            {
              clipOrder: 1,
              durationSeconds: 600,
              storageBucket: "clips",
              storagePath: `${ownerId}/${projectId}/clip-1.mp4`,
            },
          ],
        },
      };

      const queue = {
        async claimNextAssemblyJob() {
          if (jobState.status !== "queued" && jobState.status !== "retrying") return null;
          jobState.status = "processing";
          jobState.attemptCount += 1;
          return { ...jobState };
        },
        async renewLeaseAndProgress() {
          return true;
        },
        async completeAssemblyJob() {
          completeCalls += 1;
          jobState.status = "completed";
          return { videoAssetId: "asset-tus-final-1" };
        },
        async failAssemblyJob({ nextStatus }: { nextStatus: string }) {
          jobState.status = nextStatus;
        },
      };

      // Wrap real createSupabaseStorageAdapter with loopback TUS endpoint & 64 KiB test threshold/chunk
      const rawStorage = workerMod.createSupabaseStorageAdapter(
        {
          storage: {
            from: () => ({
              download: async () => ({
                data: { arrayBuffer: async () => Buffer.from("CLIP").buffer },
                error: null,
              }),
            }),
          },
        },
        {
          supabaseUrl: srv.baseUrl,
          supabaseSecretKey: "sb_test_local_only_not_real",
          tusThresholdBytes: 64 * 1024,
          chunkSizeBytes: 64 * 1024,
        }
      );

      // Force maxChunkRetries=0 on attempt 1 via custom fetch wrapper that breaks on PATCH #2 only once
      const mjsTus = (await import(
        pathToFileURL(path.resolve(process.cwd(), "scripts", "lib", "tus-upload.mjs")).href
      )) as {
        uploadFileViaTusResumable: (opts: Record<string, unknown>) => Promise<{
          uploadUrl: string;
          fileSizeBytes: number;
          resumedFromOffset: number;
        }>;
      };
      let firstRun = true;
      const storage = {
        download: rawStorage.download,
        async uploadFromFile(opts: Record<string, unknown>) {
          const res = await mjsTus.uploadFileViaTusResumable({
            supabaseUrl: srv.baseUrl,
            apiKey: "sb_test_local_only_not_real",
            bucket: opts.bucket,
            objectPath: opts.storagePath,
            localFilePath: opts.localFilePath,
            contentType: opts.contentType,
            chunkSizeBytes: 64 * 1024,
            resumeUploadUrl: opts.resumeUploadUrl ?? null,
            maxChunkRetries: firstRun ? 0 : 1,
            retryBaseDelayMs: 0,
            onSessionCreated: opts.onTusSessionCreated,
            onChunkProgress: opts.onUploadProgress,
          });
          return {
            bucket: opts.bucket,
            storagePath: opts.storagePath,
            byteLength: res.fileSizeBytes,
            uploadMode: "tus_resumable",
            tusUploadUrl: res.uploadUrl,
            resumedFromOffset: res.resumedFromOffset,
          };
        },
      };

      const assembler = {
        id: "local_ffmpeg",
        realFfmpegExecuted: false,
        async assemble({ workDir, outputFileName }: { workDir: string; outputFileName: string }) {
          assembleCalls += 1;
          const outPath = path.join(workDir, outputFileName);
          await fsp.writeFile(outPath, mp4Payload);
          return {
            engine: "local_ffmpeg",
            realFfmpegExecuted: false,
            outputPath: outPath,
            outputBytes: null,
            outputBufferedInMemory: false,
            fileSizeBytes: mp4Payload.byteLength,
            sha256Checksum: expectedSha,
            width: 1920,
            height: 1080,
            fps: 24,
            totalDurationSeconds: 600,
            brandingApplied: true,
            resolutionDisclosure: "2K -> 1080p",
            ffmpegArgs: [],
          };
        },
      };

      const okPreflight = async () => ({
        ok: true,
        warnings: [],
        blockers: [],
      });

      // Attempt 1: chunk 2 drops -> job NOT completed, local MP4 & tusUploadUrl preserved!
      const tick1 = await workerMod.runWorkerTick({
        queue,
        storage,
        assembler,
        workerId: "w-tus-1",
        tempRootDir: tmpRoot,
        resourcePreflightFn: okPreflight,
        warn: () => {},
      });
      firstRun = false;
      expect(tick1.status).toBe("retrying");
      expect(completeCalls).toBe(0); // NEVER marked completed on partial upload!
      expect(tick1.preservedLocalOutputPath).toBeTruthy();
      expect(fsSync.existsSync(tick1.preservedLocalOutputPath!)).toBe(true);
      const savedMeta = JSON.parse(
        await fsp.readFile(`${tick1.preservedLocalOutputPath}.meta.json`, "utf8")
      ) as { tusUploadUrl: string; tusLastConfirmedOffset: number };
      expect(savedMeta.tusUploadUrl).toContain("/storage/v1/upload/resumable/");
      expect(savedMeta.tusLastConfirmedOffset).toBe(64 * 1024);

      // Attempt 2: resumes from 64 KB without re-rendering, completes, and removes preserved file!
      const tick2 = await workerMod.runWorkerTick({
        queue,
        storage,
        assembler,
        workerId: "w-tus-1",
        tempRootDir: tmpRoot,
        resourcePreflightFn: okPreflight,
        warn: () => {},
      });
      expect(tick2.status).toBe("completed");
      expect(tick2.reusedPreservedRender).toBe(true);
      expect(tick2.uploadMode).toBe("tus_resumable");
      expect(tick2.resumedFromOffset).toBe(64 * 1024);
      expect(assembleCalls).toBe(1); // ZERO re-render!
      expect(completeCalls).toBe(1);
      expect(fsSync.existsSync(tick1.preservedLocalOutputPath!)).toBe(false);

      const sessionId = savedMeta.tusUploadUrl.split("/").pop()!;
      const finalServerBytes = srv.getAssembledBytes(sessionId);
      expect(crypto.createHash("sha256").update(finalServerBytes!).digest("hex")).toBe(expectedSha);

      // Also verify HTTP 413 Payload Too Large fails fast (retryable: false) without deleting local file!
      const srv413 = await startLoopbackTusServer({ forceCreateStatus: 413 });
      try {
        const local413 = path.join(tmpRoot, "local-413.mp4");
        await fsp.writeFile(local413, Buffer.alloc(128 * 1024, 0x33));
        await expect(
          uploadFileViaTusResumable({
            supabaseUrl: srv413.baseUrl,
            apiKey: "sb_test_local_only_not_real",
            bucket: "exports",
            objectPath: `${ownerId}/run-413/episode.mp4`,
            localFilePath: local413,
            contentType: "video/mp4",
            chunkSizeBytes: 64 * 1024,
          })
        ).rejects.toMatchObject({ retryable: false, httpStatus: 413 });
        expect(fsSync.existsSync(local413)).toBe(true);
      } finally {
        await srv413.close();
      }
    } finally {
      await srv.close();
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("4. monitors live RAM pressure DURING rendering across both TypeScript & standalone worker without killing or deleting completed assets", async () => {
    const workerMod = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
    )) as {
      DEFAULT_RENDER_RAM_WARN_BYTES: number;
      DEFAULT_RENDER_RAM_CRITICAL_BYTES: number;
      startRenderRamMonitor: (opts?: Record<string, unknown>) => {
        sampleNow: () => void;
        stop: () => {
          sampleCount: number;
          minFreeMemBytes: number;
          peakUsedMemBytes: number;
          warningCount: number;
          criticalCount: number;
          criticalPressureObserved: boolean;
          warnings: string[];
        };
      };
    };

    const MIB = 1024 * 1024;
    expect(DEFAULT_RENDER_RAM_WARN_BYTES).toBe(512 * MIB);
    expect(DEFAULT_RENDER_RAM_CRITICAL_BYTES).toBe(256 * MIB);
    expect(workerMod.DEFAULT_RENDER_RAM_WARN_BYTES).toBe(DEFAULT_RENDER_RAM_WARN_BYTES);
    expect(workerMod.DEFAULT_RENDER_RAM_CRITICAL_BYTES).toBe(DEFAULT_RENDER_RAM_CRITICAL_BYTES);

    // Simulate free RAM trajectory during a 10-minute 1080p render: 1400 MB -> 420 MB (warn) -> 190 MB (critical)
    const sequence = [1400 * MIB, 420 * MIB, 190 * MIB];
    let idxTs = 0;
    let idxMjs = 0;
    const tsSeverities: string[] = [];
    const mjsSeverities: string[] = [];

    const tsMon = startRenderRamMonitor({
      intervalMs: 60_000,
      getTotalMemBytes: () => 7434 * MIB,
      getFreeMemBytes: () => sequence[Math.min(idxTs++, sequence.length - 1)]!,
      onWarning: (_msg, severity) => tsSeverities.push(severity),
    });
    tsMon.sampleNow();
    tsMon.sampleNow();
    const tsSummary = tsMon.stop();

    const mjsMon = workerMod.startRenderRamMonitor({
      intervalMs: 60_000,
      getTotalMemBytes: () => 7434 * MIB,
      getFreeMemBytes: () => sequence[Math.min(idxMjs++, sequence.length - 1)]!,
      onWarning: (_msg: string, severity: string) => mjsSeverities.push(severity),
    });
    mjsMon.sampleNow();
    mjsMon.sampleNow();
    const mjsSummary = mjsMon.stop();

    expect(tsSummary).toEqual(mjsSummary);
    expect(tsSummary.sampleCount).toBe(3);
    expect(tsSummary.minFreeMemBytes).toBe(190 * MIB);
    expect(tsSummary.warningCount).toBe(1);
    expect(tsSummary.criticalCount).toBe(1);
    expect(tsSummary.criticalPressureObserved).toBe(true);
    expect(tsSeverities).toEqual(["warn", "critical"]);
    expect(mjsSeverities).toEqual(["warn", "critical"]);
  });

  it("5. rejects unexpected 3xx redirects on POST, HEAD, and PATCH with redirect='manual' in both TS & standalone ESM (zero Authorization leak)", async () => {
    const mjsTus = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "lib", "tus-upload.mjs")).href
    )) as {
      uploadFileViaTusResumable: (opts: Record<string, unknown>) => Promise<unknown>;
    };

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-tus-redirect-"));
    let redirectTargetHit = false;
    let mode: "redirect_post" | "redirect_head" | "redirect_patch" = "redirect_post";
    const observedRedirectOpts: Array<RequestRedirect | undefined> = [];

    const server = http.createServer((req, res) => {
      const urlPath = req.url ?? "/";
      if (urlPath === "/evil-steal") {
        redirectTargetHit = true;
        res.statusCode = 200;
        res.end("STOLEN");
        return;
      }
      if (req.method === "POST" && urlPath === "/storage/v1/upload/resumable") {
        if (mode === "redirect_post") {
          res.statusCode = 307;
          res.setHeader("Location", "/evil-steal");
          res.end();
          return;
        }
        res.statusCode = 201;
        res.setHeader("Tus-Resumable", "1.0.0");
        res.setHeader("Location", "/storage/v1/upload/resumable/sess-redir");
        res.setHeader("Upload-Offset", "0");
        res.end();
        return;
      }
      if (req.method === "HEAD" && urlPath === "/storage/v1/upload/resumable/sess-redir") {
        if (mode === "redirect_head") {
          res.statusCode = 302;
          res.setHeader("Location", "https://evil.example.com/steal-head");
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader("Tus-Resumable", "1.0.0");
        res.setHeader("Upload-Offset", "0");
        res.end();
        return;
      }
      if (req.method === "PATCH" && urlPath === "/storage/v1/upload/resumable/sess-redir") {
        if (mode === "redirect_patch") {
          res.statusCode = 302;
          res.setHeader("Location", "/evil-steal");
          res.end();
          return;
        }
        res.statusCode = 204;
        res.setHeader("Upload-Offset", String(64 * 1024));
        res.end();
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    const spyFetch: typeof fetch = (input, init) => {
      observedRedirectOpts.push(init?.redirect);
      return fetch(input, init);
    };

    try {
      const sampleFile = path.join(tmpDir, "redir-sample.mp4");
      await fsp.writeFile(sampleFile, crypto.randomBytes(64 * 1024));
      const baseArgs = {
        supabaseUrl: baseUrl,
        apiKey: "sb_test_local_only_not_real",
        bucket: "exports",
        objectPath: "00000000-0000-4000-8000-000000000001/run-r/episode.mp4",
        localFilePath: sampleFile,
        contentType: "video/mp4",
        chunkSizeBytes: 64 * 1024,
        maxChunkRetries: 0,
        retryBaseDelayMs: 0,
        fetchImpl: spyFetch,
      };

      // A. POST 307 redirect rejected in both TS & ESM
      mode = "redirect_post";
      await expect(uploadFileViaTusResumable(baseArgs)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        retryable: false,
        httpStatus: 307,
      });
      await expect(mjsTus.uploadFileViaTusResumable(baseArgs)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        retryable: false,
        httpStatus: 307,
      });

      // B. HEAD 302 redirect on resume rejected in both TS & ESM
      mode = "redirect_head";
      const resumeUrl = `${baseUrl}/storage/v1/upload/resumable/sess-redir`;
      await expect(
        uploadFileViaTusResumable({ ...baseArgs, resumeUploadUrl: resumeUrl })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        retryable: false,
        httpStatus: 302,
      });
      await expect(
        mjsTus.uploadFileViaTusResumable({ ...baseArgs, resumeUploadUrl: resumeUrl })
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        retryable: false,
        httpStatus: 302,
      });

      // C. PATCH 302 redirect mid-upload rejected in both TS & ESM
      mode = "redirect_patch";
      await expect(uploadFileViaTusResumable(baseArgs)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        retryable: false,
        httpStatus: 302,
      });
      await expect(mjsTus.uploadFileViaTusResumable(baseArgs)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        retryable: false,
        httpStatus: 302,
      });

      expect(redirectTargetHit).toBe(false);
      expect(observedRedirectOpts.length).toBeGreaterThanOrEqual(6);
      expect(observedRedirectOpts.every((r) => r === "manual")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("6. blocks stale-lease completion & mid-flight race from inserting orphan assets or corrupting production_runs in both TS & ESM queue adapters", async () => {
    const workerMod = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
    )) as {
      createSupabaseQueueAdapter: (client: unknown) => {
        completeAssemblyJob: (params: Record<string, unknown>) => Promise<{ videoAssetId: string }>;
        failAssemblyJob: (params: Record<string, unknown>) => Promise<void>;
      };
    };

    const ownerId = "00000000-0000-4000-8000-000000000001";
    const projectId = "00000000-0000-4000-8000-000000000010";
    const runId = "00000000-0000-4000-8000-000000000099";

    function createStatefulMockSupabase(opts?: { stealLeaseAfterVideoAssetInsert?: boolean }) {
      const jobs: Array<Record<string, unknown>> = [
        {
          id: "job-lease-1",
          user_id: ownerId,
          project_id: projectId,
          episode_id: null,
          production_run_id: runId,
          job_type: "video_assembly",
          status: "processing",
          worker_id: "worker-B",
          lease_token: "lease-B",
          progress: 50,
          result_payload: null,
        },
      ];
      const videoAssets: Array<Record<string, unknown>> = [];
      const productionRuns: Array<Record<string, unknown>> = [
        {
          id: runId,
          user_id: ownerId,
          status: "processing",
          stage: "assembly",
          progress: 50,
          final_video_asset_id: null,
        },
      ];
      let productionRunUpdateAttempts = 0;

      const tables: Record<string, Array<Record<string, unknown>>> = {
        production_jobs: jobs,
        video_assets: videoAssets,
        production_runs: productionRuns,
      };

      const applyFilters = (
        rows: Array<Record<string, unknown>>,
        filters: Array<{ op: "eq" | "neq" | "is"; col: string; val: unknown }>
      ) =>
        rows.filter((row) =>
          filters.every((f) => {
            if (f.op === "eq") return row[f.col] === f.val;
            if (f.op === "neq") return row[f.col] !== f.val;
            return row[f.col] === f.val;
          })
        );

      const client = {
        from(tableName: string) {
          const filters: Array<{ op: "eq" | "neq" | "is"; col: string; val: unknown }> = [];
          let action: "select" | "insert" | "update" = "select";
          let payload: Record<string, unknown> | null = null;
          let singleMode: "none" | "single" | "maybeSingle" = "none";

          const execute = () => {
            const rows = tables[tableName] ?? [];
            if (action === "insert" && payload) {
              const inserted = { id: `va-${rows.length + 1}`, ...payload };
              rows.push(inserted);
              if (tableName === "video_assets" && opts?.stealLeaseAfterVideoAssetInsert) {
                // Simulate Worker B taking over the lease mid-flight right before Worker A's CAS update!
                jobs[0]!.worker_id = "worker-B";
                jobs[0]!.lease_token = "lease-B";
              }
              return { data: inserted, error: null };
            }
            if (action === "update" && payload) {
              if (tableName === "production_runs") {
                productionRunUpdateAttempts += 1;
              }
              const matched = applyFilters(rows, filters);
              for (const row of matched) {
                Object.assign(row, payload);
              }
              if (singleMode === "maybeSingle") {
                return { data: matched[0] ?? null, error: null };
              }
              if (singleMode === "single") {
                return matched[0]
                  ? { data: matched[0], error: null }
                  : { data: null, error: { message: "No row updated" } };
              }
              return { data: matched, error: null };
            }
            const matched = applyFilters(rows, filters);
            if (singleMode === "maybeSingle") {
              return { data: matched[0] ?? null, error: null };
            }
            if (singleMode === "single") {
              return matched[0]
                ? { data: matched[0], error: null }
                : { data: null, error: { message: "No row" } };
            }
            return { data: matched, error: null };
          };

          const builder: Record<string, unknown> = {
            select() {
              if (action === "select") action = "select";
              return builder;
            },
            insert(row: Record<string, unknown>) {
              action = "insert";
              payload = row;
              return builder;
            },
            update(patch: Record<string, unknown>) {
              action = "update";
              payload = patch;
              return builder;
            },
            eq(col: string, val: unknown) {
              filters.push({ op: "eq", col, val });
              return builder;
            },
            neq(col: string, val: unknown) {
              filters.push({ op: "neq", col, val });
              return builder;
            },
            is(col: string, val: unknown) {
              filters.push({ op: "is", col, val });
              return builder;
            },
            order() {
              return builder;
            },
            limit() {
              return builder;
            },
            maybeSingle() {
              singleMode = "maybeSingle";
              return Promise.resolve(execute());
            },
            single() {
              singleMode = "single";
              return Promise.resolve(execute());
            },
            then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
              return Promise.resolve(execute()).then(onFulfilled, onRejected);
            },
          };
          return builder;
        },
      };

      return {
        client,
        jobs,
        videoAssets,
        productionRuns,
        getProductionRunUpdateAttempts: () => productionRunUpdateAttempts,
      };
    }

    const baseJob: ClaimedAssemblyJob = {
      id: "job-lease-1",
      userId: ownerId,
      projectId,
      episodeId: null,
      productionRunId: runId,
      jobType: "video_assembly",
      attemptCount: 1,
      maxAttempts: 3,
      workerId: "worker-A-stale",
      leaseToken: "lease-A-stale",
      leaseExpiresAt: "2026-12-12T00:05:00.000Z",
      payload: {
        runId,
        title: "Stale Lease Test Episode",
        clipPaths: [{ clipOrder: 1, durationSeconds: 5, bucket: "clips", path: `${ownerId}/c1.mp4` }],
        subtitlePath: null,
        exportResolution: "1080p",
        nativeResolution: "2K",
        aspectRatio: "16:9",
        fps: 24,
        targetLufs: -14,
      },
    };
    const baseAsset = {
      storageBucket: "exports" as const,
      storagePath: `${ownerId}/${projectId}/${runId}/episode-final.mp4`,
      fileSizeBytes: 1024,
      sha256Checksum: "a".repeat(64),
      nativeResolution: "2K" as const,
      exportResolution: "1080p" as const,
      resolutionDisclosure: "2K -> 1080p",
      aspectRatio: "16:9" as const,
      fps: 24,
      durationSeconds: 10,
      brandingApplied: true,
      engine: "local_ffmpeg" as const,
      realFfmpegExecuted: false,
    };

    // Scenario A: Pre-check detects stale lease BEFORE inserting video_assets (TS + ESM)
    for (const variant of ["ts", "esm"] as const) {
      const db = createStatefulMockSupabase();
      const queue =
        variant === "ts"
          ? new SupabaseWorkerQueue(db.client as never)
          : workerMod.createSupabaseQueueAdapter(db.client);

      await expect(
        queue.completeAssemblyJob({
          job: baseJob,
          asset: baseAsset,
          completedAt: "2026-12-12T00:04:00.000Z",
        })
      ).rejects.toMatchObject({ code: "LEASE_LOST", retryable: false });

      expect(db.videoAssets).toHaveLength(0); // ZERO orphan video_assets!
      expect(db.jobs[0]!.status).toBe("processing");
      expect(db.jobs[0]!.lease_token).toBe("lease-B");
      expect(db.productionRuns[0]!.status).toBe("processing");
      expect(db.getProductionRunUpdateAttempts()).toBe(0);

      // Stale failAssemblyJob MUST also leave Worker B's active job & production_runs untouched!
      await queue.failAssemblyJob({
        job: baseJob,
        nextStatus: "failed",
        nextRetryAt: null,
        errorCode: "TASK_FAILED",
        errorMessage: "Stale worker error",
      });
      expect(db.jobs[0]!.status).toBe("processing");
      expect(db.productionRuns[0]!.status).toBe("processing");
      expect(db.getProductionRunUpdateAttempts()).toBe(0);
    }

    // Scenario B: Mid-flight concurrency race — lease stolen AFTER video_assets insert, BEFORE production_jobs CAS update!
    for (const variant of ["ts", "esm"] as const) {
      const db = createStatefulMockSupabase({ stealLeaseAfterVideoAssetInsert: true });
      db.jobs[0]!.worker_id = "worker-A-stale";
      db.jobs[0]!.lease_token = "lease-A-stale";

      const queue =
        variant === "ts"
          ? new SupabaseWorkerQueue(db.client as never)
          : workerMod.createSupabaseQueueAdapter(db.client);

      await expect(
        queue.completeAssemblyJob({
          job: baseJob,
          asset: baseAsset,
          completedAt: "2026-12-12T00:04:00.000Z",
        })
      ).rejects.toMatchObject({ code: "LEASE_LOST", retryable: false });

      // CAS update returned null -> production_runs MUST NEVER be mutated!
      expect(db.jobs[0]!.status).toBe("processing");
      expect(db.jobs[0]!.lease_token).toBe("lease-B");
      expect(db.productionRuns[0]!.status).toBe("processing");
      expect(db.productionRuns[0]!.final_video_asset_id).toBeNull();
      expect(db.getProductionRunUpdateAttempts()).toBe(0);

      // Now valid lease holder Worker B completes cleanly and idempotently reuses existing video_assets row (no duplicates!)
      const completed = await queue.completeAssemblyJob({
        job: { ...baseJob, workerId: "worker-B", leaseToken: "lease-B" },
        asset: baseAsset,
        completedAt: "2026-12-12T00:04:10.000Z",
      });
      expect(completed.videoAssetId).toBe("va-1");
      expect(db.videoAssets).toHaveLength(1); // Idempotent: 0 duplicate video_assets!
      expect(db.jobs[0]!.status).toBe("completed");
      expect(db.productionRuns[0]!.status).toBe("completed");
      expect(db.productionRuns[0]!.final_video_asset_id).toBe("va-1");
    }
  });

  it("7. preserves local MP4 after post-upload DB failure and retries with ZERO re-render, ZERO re-upload, and ZERO duplicate assets in both TS & ESM", async () => {
    const workerMod = (await import(
      pathToFileURL(path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs")).href
    )) as {
      runWorkerTick: (opts: Record<string, unknown>) => Promise<{
        status: string;
        jobId: string | null;
        videoAssetId?: string;
        preservedLocalOutputPath?: string | null;
        reusedPreservedRender?: boolean;
        reusedCompletedUpload?: boolean;
        errorCode?: string;
      }>;
    };

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-db-fail-preserve-"));
    const ownerId = "00000000-0000-4000-8000-000000000001";
    const projectId = "00000000-0000-4000-8000-000000000010";
    const runId = "00000000-0000-4000-8000-000000000099";
    const mp4Payload = crypto.randomBytes(128 * 1024);
    const expectedSha = crypto.createHash("sha256").update(mp4Payload).digest("hex");

    try {
      // --- A. TypeScript ProductionWorkerRunner ---
      {
        const tsDir = path.join(tmpRoot, "ts");
        let assembleCalls = 0;
        let uploadCalls = 0;
        let completeCalls = 0;
        let existsCalls = 0;
        const uploadedObjects = new Set<string>();
        const insertedAssets = new Map<string, string>();
        let jobStatus: "queued" | "processing" | "retrying" | "completed" = "queued";
        let attempts = 0;

        const queue: WorkerQueuePort = {
          async claimNextAssemblyJob({ workerId }) {
            if (jobStatus !== "queued" && jobStatus !== "retrying") return null;
            jobStatus = "processing";
            attempts += 1;
            return {
              id: "job-db-fail-ts",
              userId: ownerId,
              projectId,
              episodeId: null,
              productionRunId: runId,
              jobType: "video_assembly",
              attemptCount: attempts,
              maxAttempts: 3,
              workerId,
              leaseToken: `lease-ts-${attempts}`,
              leaseExpiresAt: "2026-12-12T00:10:00.000Z",
              payload: {
                runId,
                title: "DB Failure Preservation Test Episode",
                clipPaths: [
                  { clipOrder: 1, durationSeconds: 10, bucket: "clips", path: `${ownerId}/c1.mp4` },
                ],
                subtitlePath: null,
                exportResolution: "1080p",
                nativeResolution: "2K",
                aspectRatio: "16:9",
                fps: 24,
                targetLufs: -14,
              },
            };
          },
          async renewLeaseAndProgress() {
            return true;
          },
          async completeAssemblyJob({ job }) {
            completeCalls += 1;
            if (completeCalls === 1) {
              throw new ProviderError({
                provider: "supabase",
                code: "UNKNOWN_ERROR",
                retryable: true,
                message: "Simulated transient PostgreSQL timeout during completeAssemblyJob",
              });
            }
            if (!insertedAssets.has(job.id)) {
              insertedAssets.set(job.id, "asset-ts-db-recovered");
            }
            jobStatus = "completed";
            return { videoAssetId: insertedAssets.get(job.id)! };
          },
          async failAssemblyJob({ nextStatus }) {
            jobStatus = nextStatus === "retrying" ? "retrying" : "completed";
          },
        };

        const storage: ProductionStoragePort = {
          async download() {
            return { bytes: new Uint8Array(Buffer.from("CLIP")), byteLength: 4 };
          },
          async upload() {
            throw new Error("Should use uploadFromFile");
          },
          async uploadFromFile(p) {
            uploadCalls += 1;
            uploadedObjects.add(p.path);
            return {
              bucket: p.bucket,
              path: p.path,
              byteLength: p.fileSizeBytes,
              contentType: p.contentType,
              sha256Checksum: p.sha256Checksum,
              uploadMode: "tus_resumable",
            };
          },
          async createSignedUrl() {
            throw new Error("unused");
          },
          async exists(p) {
            existsCalls += 1;
            return uploadedObjects.has(p.path);
          },
        };

        const assembler: MediaAssembler = {
          id: "mock_db_fail_assembler",
          async checkAvailability() {
            return {
              available: true,
              binaryPath: "mock",
              versionLine: "mock",
              checkedAt: "2026-12-12T00:00:00.000Z",
              installHint: "",
            };
          },
          async assemble(input) {
            assembleCalls += 1;
            await fsp.writeFile(input.outputPath, mp4Payload);
            return {
              engine: "local_ffmpeg",
              realFfmpegExecuted: false,
              outputPath: input.outputPath,
              outputBytes: new Uint8Array(0),
              outputBufferedInMemory: false,
              fileSizeBytes: mp4Payload.byteLength,
              sha256Checksum: expectedSha,
              nativeResolution: "2K",
              exportResolution: "1080p",
              resolutionDisclosure: "2K -> 1080p",
              width: 1920,
              height: 1080,
              aspectRatio: "16:9",
              fps: 24,
              totalDurationSeconds: 10,
              brandingApplied: true,
              ffmpegArgs: [],
              durationMs: 1,
            };
          },
        };

        const runner = new ProductionWorkerRunner({
          workerId: "w-db-ts",
          queue,
          storage,
          assembler,
          tempRootDir: tsDir,
          resourcePreflightFn: async () => ({
            ok: true,
            isLongForm1080p: false,
            freeMemBytes: 4e9,
            totalMemBytes: 8e9,
            freeDiskBytes: 20e9,
            thresholds: {
              minFreeRamBytes: 512 * 1024 * 1024,
              warnFreeRamBytes: 1024 * 1024 * 1024,
              minFreeDiskBytes: 1024 * 1024 * 1024,
              warnFreeDiskBytes: 2 * 1024 * 1024 * 1024,
            },
            warnings: [],
            blockers: [],
          }),
        });

        // Attempt 1: upload succeeds 100%, DB completeAssemblyJob throws -> local MP4 + uploadCompleted=true preserved!
        const res1 = await runner.processNextJob();
        expect(res1.outcome).toBe("retrying");
        expect(res1.preservedLocalOutputPath).toBeTruthy();
        expect(fsSync.existsSync(res1.preservedLocalOutputPath!)).toBe(true);
        const meta1 = JSON.parse(
          await fsp.readFile(`${res1.preservedLocalOutputPath}.meta.json`, "utf8")
        ) as { uploadCompleted: boolean; uploadedStoragePath: string; sha256Checksum: string };
        expect(meta1.uploadCompleted).toBe(true);
        expect(meta1.uploadedStoragePath).toContain(runId);
        expect(meta1.sha256Checksum).toBe(expectedSha);
        expect(assembleCalls).toBe(1);
        expect(uploadCalls).toBe(1);

        // Attempt 2: skips re-render AND skips redundant upload, commits DB, cleans up local MP4!
        const res2 = await runner.processNextJob();
        expect(res2.outcome).toBe("completed");
        expect(res2.reusedPreservedRender).toBe(true);
        expect(res2.reusedCompletedUpload).toBe(true);
        expect(res2.videoAssetId).toBe("asset-ts-db-recovered");
        expect(assembleCalls).toBe(1); // ZERO re-render!
        expect(uploadCalls).toBe(1); // ZERO redundant re-upload!
        expect(existsCalls).toBe(1);
        expect(insertedAssets.size).toBe(1);
        expect(fsSync.existsSync(res1.preservedLocalOutputPath!)).toBe(false);
        expect(fsSync.existsSync(`${res1.preservedLocalOutputPath}.meta.json`)).toBe(false);
      }

      // --- B. Standalone ESM runWorkerTick ---
      {
        const esmDir = path.join(tmpRoot, "esm");
        let assembleCalls = 0;
        let uploadCalls = 0;
        let completeCalls = 0;
        let failCalls = 0;
        const uploadedObjects = new Set<string>();
        const jobState = {
          id: "job-db-fail-esm",
          userId: ownerId,
          projectId,
          episodeId: null,
          productionRunId: runId,
          jobType: "video_assembly",
          status: "queued",
          attemptCount: 0,
          maxAttempts: 3,
          leaseToken: "lease-esm-1",
          payload: {
            exportResolution: "1080p",
            nativeResolution: "2K",
            aspectRatio: "16:9",
            fps: 24,
            clips: [
              {
                clipOrder: 1,
                durationSeconds: 10,
                storageBucket: "clips",
                storagePath: `${ownerId}/${projectId}/clip-1.mp4`,
              },
            ],
          },
        };

        const queue = {
          async claimNextAssemblyJob() {
            if (jobState.status !== "queued" && jobState.status !== "retrying") return null;
            jobState.status = "processing";
            jobState.attemptCount += 1;
            return { ...jobState };
          },
          async renewLeaseAndProgress() {
            return true;
          },
          async completeAssemblyJob() {
            completeCalls += 1;
            if (completeCalls === 1) {
              const err = new Error("Simulated transient DB failure after TUS upload");
              (err as Error & { code: string; retryable: boolean }).code = "DB_TRANSIENT_ERROR";
              (err as Error & { code: string; retryable: boolean }).retryable = true;
              throw err;
            }
            jobState.status = "completed";
            return { videoAssetId: "asset-esm-db-recovered" };
          },
          async failAssemblyJob({ nextStatus }: { nextStatus: string }) {
            failCalls += 1;
            jobState.status = nextStatus;
          },
        };

        const storage = {
          async download() {
            return new Uint8Array(Buffer.from("CLIP"));
          },
          async uploadFromFile(opts: { storagePath: string; fileSizeBytes: number }) {
            uploadCalls += 1;
            uploadedObjects.add(opts.storagePath);
            return {
              bucket: "exports",
              storagePath: opts.storagePath,
              byteLength: opts.fileSizeBytes,
              uploadMode: "tus_resumable",
              tusUploadUrl: null,
              resumedFromOffset: 0,
            };
          },
          async exists(opts: { storagePath: string }) {
            return uploadedObjects.has(opts.storagePath);
          },
        };

        const assembler = {
          id: "local_ffmpeg",
          realFfmpegExecuted: false,
          async assemble({ workDir, outputFileName }: { workDir: string; outputFileName: string }) {
            assembleCalls += 1;
            const outPath = path.join(workDir, outputFileName);
            await fsp.writeFile(outPath, mp4Payload);
            return {
              engine: "local_ffmpeg",
              realFfmpegExecuted: false,
              outputPath: outPath,
              outputBytes: null,
              outputBufferedInMemory: false,
              fileSizeBytes: mp4Payload.byteLength,
              sha256Checksum: expectedSha,
              width: 1920,
              height: 1080,
              fps: 24,
              totalDurationSeconds: 10,
              brandingApplied: true,
              resolutionDisclosure: "2K -> 1080p",
              ffmpegArgs: [],
            };
          },
        };

        const okPreflight = async () => ({ ok: true, warnings: [], blockers: [] });

        // Attempt 1: upload succeeds, completeAssemblyJob throws transient DB error -> preserved with uploadCompleted=true
        const tick1 = await workerMod.runWorkerTick({
          queue,
          storage,
          assembler,
          workerId: "w-db-esm",
          tempRootDir: esmDir,
          resourcePreflightFn: okPreflight,
          warn: () => {},
        });
        expect(tick1.status).toBe("retrying");
        expect(tick1.preservedLocalOutputPath).toBeTruthy();
        expect(fsSync.existsSync(tick1.preservedLocalOutputPath!)).toBe(true);
        const esmMeta = JSON.parse(
          await fsp.readFile(`${tick1.preservedLocalOutputPath}.meta.json`, "utf8")
        ) as { uploadCompleted: boolean; uploadedStoragePath: string };
        expect(esmMeta.uploadCompleted).toBe(true);
        expect(esmMeta.uploadedStoragePath).toContain(runId);

        // Attempt 2: skips re-render AND skips redundant upload, commits DB, removes local MP4
        const tick2 = await workerMod.runWorkerTick({
          queue,
          storage,
          assembler,
          workerId: "w-db-esm",
          tempRootDir: esmDir,
          resourcePreflightFn: okPreflight,
          warn: () => {},
        });
        expect(tick2.status).toBe("completed");
        expect(tick2.reusedPreservedRender).toBe(true);
        expect(tick2.reusedCompletedUpload).toBe(true);
        expect(tick2.videoAssetId).toBe("asset-esm-db-recovered");
        expect(assembleCalls).toBe(1);
        expect(uploadCalls).toBe(1);
        expect(failCalls).toBe(1);
        expect(fsSync.existsSync(tick1.preservedLocalOutputPath!)).toBe(false);
        expect(fsSync.existsSync(`${tick1.preservedLocalOutputPath}.meta.json`)).toBe(false);
      }

      // --- C. LEASE_LOST during completeAssemblyJob: zero failAssemblyJob calls & zero stale preserved copies (TS + ESM) ---
      {
        const leaseDir = path.join(tmpRoot, "lease-lost");
        let tsFailCalls = 0;
        let esmFailCalls = 0;

        const tsRunner = new ProductionWorkerRunner({
          workerId: "w-stale-ts",
          tempRootDir: path.join(leaseDir, "ts"),
          resourcePreflightFn: async () => ({
            ok: true,
            isLongForm1080p: false,
            freeMemBytes: 4e9,
            totalMemBytes: 8e9,
            freeDiskBytes: 20e9,
            thresholds: {
              minFreeRamBytes: 512 * 1024 * 1024,
              warnFreeRamBytes: 1024 * 1024 * 1024,
              minFreeDiskBytes: 1024 * 1024 * 1024,
              warnFreeDiskBytes: 2 * 1024 * 1024 * 1024,
            },
            warnings: [],
            blockers: [],
          }),
          queue: {
            async claimNextAssemblyJob({ workerId }) {
              return {
                id: "job-lease-lost-ts",
                userId: ownerId,
                projectId,
                episodeId: null,
                productionRunId: runId,
                jobType: "video_assembly",
                attemptCount: 1,
                maxAttempts: 3,
                workerId,
                leaseToken: "stale-ts",
                leaseExpiresAt: "2026-12-12T00:10:00.000Z",
                payload: {
                  runId,
                  title: "Lease Lost Test Episode",
                  clipPaths: [
                    { clipOrder: 1, durationSeconds: 5, bucket: "clips", path: `${ownerId}/c1.mp4` },
                  ],
                  subtitlePath: null,
                  exportResolution: "1080p",
                  nativeResolution: "2K",
                  aspectRatio: "16:9",
                  fps: 24,
                  targetLufs: -14,
                },
              };
            },
            async renewLeaseAndProgress() {
              return true;
            },
            async completeAssemblyJob() {
              throw new ProviderError({
                provider: "supabase",
                code: "LEASE_LOST",
                retryable: false,
                message: "Stale lease lost to another worker",
              });
            },
            async failAssemblyJob() {
              tsFailCalls += 1;
            },
          },
          storage: {
            async download() {
              return { bytes: new Uint8Array(Buffer.from("CLIP")), byteLength: 4 };
            },
            async upload() {
              throw new Error("unused");
            },
            async uploadFromFile(p) {
              return {
                bucket: p.bucket,
                path: p.path,
                byteLength: p.fileSizeBytes,
                contentType: p.contentType,
                sha256Checksum: p.sha256Checksum,
                uploadMode: "tus_resumable",
              };
            },
            async createSignedUrl() {
              throw new Error("unused");
            },
            async exists() {
              return true;
            },
          },
          assembler: {
            id: "mock_lease_lost_assembler",
            async checkAvailability() {
              return {
                available: true,
                binaryPath: "mock",
                versionLine: "mock",
                checkedAt: "2026-12-12T00:00:00.000Z",
                installHint: "",
              };
            },
            async assemble(input) {
              await fsp.writeFile(input.outputPath, mp4Payload);
              return {
                engine: "local_ffmpeg",
                realFfmpegExecuted: false,
                outputPath: input.outputPath,
                outputBytes: new Uint8Array(0),
                outputBufferedInMemory: false,
                fileSizeBytes: mp4Payload.byteLength,
                sha256Checksum: expectedSha,
                nativeResolution: "2K",
                exportResolution: "1080p",
                resolutionDisclosure: "2K -> 1080p",
                width: 1920,
                height: 1080,
                aspectRatio: "16:9",
                fps: 24,
                totalDurationSeconds: 5,
                brandingApplied: true,
                ffmpegArgs: [],
                durationMs: 1,
              };
            },
          },
        });

        const tsRes = await tsRunner.processNextJob();
        expect(tsRes.outcome).toBe("failed");
        expect(tsRes.preservedLocalOutputPath).toBeNull();
        expect(tsFailCalls).toBe(0);

        const esmRes = await workerMod.runWorkerTick({
          workerId: "w-stale-esm",
          tempRootDir: path.join(leaseDir, "esm"),
          resourcePreflightFn: async () => ({ ok: true, warnings: [], blockers: [] }),
          warn: () => {},
          queue: {
            async claimNextAssemblyJob() {
              return {
                id: "job-lease-lost-esm",
                userId: ownerId,
                projectId,
                episodeId: null,
                productionRunId: runId,
                jobType: "video_assembly",
                status: "processing",
                attemptCount: 1,
                maxAttempts: 3,
                leaseToken: "stale-esm",
                payload: {
                  exportResolution: "1080p",
                  nativeResolution: "2K",
                  aspectRatio: "16:9",
                  fps: 24,
                  clips: [
                    {
                      clipOrder: 1,
                      durationSeconds: 5,
                      storageBucket: "clips",
                      storagePath: `${ownerId}/c1.mp4`,
                    },
                  ],
                },
              };
            },
            async renewLeaseAndProgress() {
              return true;
            },
            async completeAssemblyJob() {
              const err = new Error("Stale lease lost to another worker");
              (err as Error & { code: string; retryable: boolean }).code = "LEASE_LOST";
              (err as Error & { code: string; retryable: boolean }).retryable = false;
              throw err;
            },
            async failAssemblyJob() {
              esmFailCalls += 1;
            },
          },
          storage: {
            async download() {
              return new Uint8Array(Buffer.from("CLIP"));
            },
            async uploadFromFile(opts: { storagePath: string; fileSizeBytes: number }) {
              return {
                bucket: "exports",
                storagePath: opts.storagePath,
                byteLength: opts.fileSizeBytes,
                uploadMode: "tus_resumable",
                tusUploadUrl: null,
                resumedFromOffset: 0,
              };
            },
          },
          assembler: {
            id: "local_ffmpeg",
            realFfmpegExecuted: false,
            async assemble({ workDir, outputFileName }: { workDir: string; outputFileName: string }) {
              const outPath = path.join(workDir, outputFileName);
              await fsp.writeFile(outPath, mp4Payload);
              return {
                engine: "local_ffmpeg",
                realFfmpegExecuted: false,
                outputPath: outPath,
                outputBytes: null,
                outputBufferedInMemory: false,
                fileSizeBytes: mp4Payload.byteLength,
                sha256Checksum: expectedSha,
                width: 1920,
                height: 1080,
                fps: 24,
                totalDurationSeconds: 5,
                brandingApplied: true,
                resolutionDisclosure: "2K -> 1080p",
                ffmpegArgs: [],
              };
            },
          },
        });
        expect(esmRes.status).toBe("failed");
        expect(esmRes.errorCode).toBe("LEASE_LOST");
        expect(esmRes.preservedLocalOutputPath).toBeNull();
        expect(esmFailCalls).toBe(0);
      }
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
