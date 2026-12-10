import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";

const execFileAsync = promisify(execFile);

const STAGING_REF = "stagref1234567890xyz";
const STAGING_URL = `https://${STAGING_REF}.supabase.co`;
const STAGING_SECRET = "sb_secret_staging_dummy_1234567890abcdef";

const PROD_REF = "prodref9876543210abc";
const PROD_URL = `https://${PROD_REF}.supabase.co`;
const PROD_SECRET = "sb_secret_prod_dummy_9876543210fedcba";

const WRONG_EXPECTED_REF = "otherref5555555555qq";

const WORKER_SCRIPT_PATH = path.resolve(process.cwd(), "scripts", "ffmpeg-worker.mjs");

interface WorkerGuardExports {
  maskSupabaseProjectRef: (rawRef?: string) => string;
  extractSupabaseProjectRef: (rawUrl?: string) => {
    ok: boolean;
    code: string;
    normalizedUrl: string | null;
    projectRef: string | null;
    maskedRef: string;
    hostSuffix: string | null;
  };
  parseForbiddenProjectRefs: (raw?: string) => { refs: string[]; invalidTokens: string[] };
  validateSupabaseTargetGuard: (env?: Record<string, string | undefined>) => {
    ok: boolean;
    code: string;
    normalizedUrl: string | null;
    maskedActualRef: string;
    maskedExpectedRef: string | null;
    forbiddenConfiguredCount: number;
    hasSecretKey: boolean;
    message: string;
  };
  loadWorkerEnv: (opts?: {
    rootDir?: string;
    envFile?: string | null;
    envFileError?: string | null;
    targetEnv?: Record<string, string | undefined>;
  }) => {
    ok: boolean;
    code: string;
    source: string;
    filePath: string | null;
    fallbackToEnvLocalBlocked: boolean;
    keysLoaded: string[];
    message: string;
  };
  parseCliArgs: (
    argv: string[],
    env?: Record<string, string | undefined>
  ) => {
    mode: string;
    envFile: string | null;
    envFileError: string | null;
    workerId: string;
    pollSeconds: number;
    leaseSeconds: number;
  };
  sanitizeSecrets: (input: string) => string;
  runWorkerStartup: (opts?: Record<string, unknown>) => Promise<{
    exitCode: number;
    mode: string;
    code?: string;
    envLoad: {
      ok: boolean;
      code: string;
      source: string;
      fallbackToEnvLocalBlocked: boolean;
    } | null;
    guard: {
      ok: boolean;
      code: string;
      maskedActualRef: string;
      maskedExpectedRef: string | null;
      forbiddenConfiguredCount: number;
      hasSecretKey: boolean;
      message: string;
    } | null;
    clientInitialized?: boolean;
  }>;
}

async function importWorker(): Promise<WorkerGuardExports> {
  return import(pathToFileURL(WORKER_SCRIPT_PATH).href) as Promise<WorkerGuardExports>;
}

/**
 * Spawns the real Node CLI strictly with `--check` (NEVER `--once` or `--poll`!)
 * in an isolated temp cwd with zero inherited Supabase env variables.
 */
async function runWorkerCheckSubprocess(
  cwd: string,
  extraArgs: string[],
  nodePreArgs: string[] = []
) {
  const cleanEnv: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
  };

  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [...nodePreArgs, WORKER_SCRIPT_PATH, "--check", ...extraArgs],
      { cwd, env: cleanEnv, shell: false, timeout: 10_000, windowsHide: true }
    );
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

describe("SHAA Productions — Local FFmpeg Worker Fail-Closed Supabase Target Guard (Tahap 7)", () => {
  it("1. accepts matching Staging target via --env-file=.env.staging.local, displays only masked ref, and leaks zero credentials", async () => {
    const worker = await importWorker();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-guard-staging-ok-"));

    try {
      // Production .env.local coexists in cwd and MUST be ignored when --env-file is passed
      await fsp.writeFile(
        path.join(tmpDir, ".env.local"),
        [
          `SUPABASE_URL=${PROD_URL}`,
          `SUPABASE_SECRET_KEY=${PROD_SECRET}`,
          `WORKER_ID=prod-local-must-not-load`,
        ].join("\n"),
        "utf8"
      );

      await fsp.writeFile(
        path.join(tmpDir, ".env.staging.local"),
        [
          `SUPABASE_URL=${STAGING_URL}/rest/v1/`,
          `SUPABASE_SECRET_KEY=${STAGING_SECRET}`,
          `EXPECTED_SUPABASE_PROJECT_REF=${STAGING_REF}`,
          `FORBIDDEN_SUPABASE_PROJECT_REF=${PROD_REF}`,
          `WORKER_ID=shaa-staging-win-01`,
        ].join("\n"),
        "utf8"
      );

      const logs: string[] = [];
      const errors: string[] = [];
      const createSupabaseClientSpy = vi.fn();
      const createQueueAdapterSpy = vi.fn();
      const createStorageAdapterSpy = vi.fn();
      const isolatedEnv: Record<string, string | undefined> = {};

      const res = await worker.runWorkerStartup({
        argv: ["--check", "--env-file=.env.staging.local"],
        cwd: tmpDir,
        env: isolatedEnv,
        checkBinaryFn: async () => ({
          available: true,
          binaryPath: "ffmpeg",
          version: "ffmpeg version 9.1-test",
        }),
        resolveFontFn: () => "C:\\Windows\\Fonts\\arial.ttf",
        createSupabaseClientFn: createSupabaseClientSpy,
        createQueueAdapterFn: createQueueAdapterSpy,
        createStorageAdapterFn: createStorageAdapterSpy,
        log: (m: string) => logs.push(m),
        warn: (m: string) => logs.push(m),
        errorLog: (m: string) => errors.push(m),
      });

      expect(res.exitCode).toBe(0);
      expect(res.code).toBe("OK");
      expect(res.guard?.ok).toBe(true);
      expect(res.guard?.maskedActualRef).toBe("stag****0xyz");
      expect(res.guard?.maskedExpectedRef).toBe("stag****0xyz");
      expect(res.guard?.forbiddenConfiguredCount).toBe(1);
      expect(res.clientInitialized).toBe(false);
      expect(createSupabaseClientSpy).not.toHaveBeenCalled();
      expect(createQueueAdapterSpy).not.toHaveBeenCalled();
      expect(createStorageAdapterSpy).not.toHaveBeenCalled();
      expect(isolatedEnv.WORKER_ID).toBe("shaa-staging-win-01");

      const combinedLogs = [...logs, ...errors].join("\n");
      expect(combinedLogs).toContain("stag****0xyz");
      expect(combinedLogs).toContain("VERIFIED (fail-closed)");
      expect(combinedLogs).toContain(".env.staging.local; .env.local disabled");
      // Strictly ZERO raw refs, full URLs, or secrets in output
      expect(combinedLogs).not.toContain(STAGING_REF);
      expect(combinedLogs).not.toContain(PROD_REF);
      expect(combinedLogs).not.toContain(STAGING_SECRET);
      expect(combinedLogs).not.toContain(PROD_SECRET);
      expect(combinedLogs).not.toContain("sb_secret_");

      // Also verify real CLI process exit code 0 on `--check` (never --once/--poll)
      const cli = await runWorkerCheckSubprocess(tmpDir, ["--env-file=.env.staging.local"]);
      expect(cli.exitCode).toBe(0);
      const cliOut = `${cli.stdout}\n${cli.stderr}`;
      expect(cliOut).toContain("stag****0xyz");
      expect(cliOut).toContain("VERIFIED (fail-closed)");
      expect(cliOut).not.toContain(STAGING_REF);
      expect(cliOut).not.toContain(STAGING_SECRET);
      expect(cliOut).not.toContain(PROD_REF);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. rejects Production target via FORBIDDEN_SUPABASE_PROJECT_REF across --check, --once, and --poll before DB client init", async () => {
    const worker = await importWorker();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-guard-prod-denied-"));

    try {
      // Even if EXPECTED_SUPABASE_PROJECT_REF also matches Production, FORBIDDEN MUST ALWAYS WIN!
      await fsp.writeFile(
        path.join(tmpDir, ".env.staging.local"),
        [
          `SUPABASE_URL=${PROD_URL}`,
          `SUPABASE_SECRET_KEY=${PROD_SECRET}`,
          `EXPECTED_SUPABASE_PROJECT_REF=${PROD_REF}`,
          `FORBIDDEN_SUPABASE_PROJECT_REF=${PROD_REF},legacyref000011112222`,
        ].join("\n"),
        "utf8"
      );

      for (const modeArg of ["--check", "--once", "--poll=10"]) {
        const createSupabaseClientSpy = vi.fn();
        const createQueueAdapterSpy = vi.fn();
        const createStorageAdapterSpy = vi.fn();
        const runTickSpy = vi.fn();
        const output: string[] = [];

        const res = await worker.runWorkerStartup({
          argv: [modeArg, "--env-file=.env.staging.local"],
          cwd: tmpDir,
          env: {},
          checkBinaryFn: async () => ({
            available: true,
            binaryPath: "ffmpeg",
            version: "ffmpeg version 9.1-test",
          }),
          resolveFontFn: () => "C:\\Windows\\Fonts\\arial.ttf",
          createSupabaseClientFn: createSupabaseClientSpy,
          createQueueAdapterFn: createQueueAdapterSpy,
          createStorageAdapterFn: createStorageAdapterSpy,
          runTickFn: runTickSpy,
          log: (m: string) => output.push(m),
          warn: (m: string) => output.push(m),
          errorLog: (m: string) => output.push(m),
        });

        expect(res.exitCode).toBe(1);
        expect(res.code).toBe("FORBIDDEN_SUPABASE_PROJECT");
        expect(res.guard?.ok).toBe(false);
        expect(res.guard?.maskedActualRef).toBe("prod****0abc");
        expect(res.clientInitialized).toBe(false);
        expect(createSupabaseClientSpy).not.toHaveBeenCalled();
        expect(createQueueAdapterSpy).not.toHaveBeenCalled();
        expect(createStorageAdapterSpy).not.toHaveBeenCalled();
        expect(runTickSpy).not.toHaveBeenCalled();

        const joined = output.join("\n");
        expect(joined).toContain("prod****0abc");
        expect(joined).toContain("FORBIDDEN_SUPABASE_PROJECT");
        expect(joined).not.toContain(PROD_REF);
        expect(joined).not.toContain(PROD_SECRET);
      }

      // Real CLI `--check` subprocess exits with code 1
      const cli = await runWorkerCheckSubprocess(tmpDir, ["--env-file=.env.staging.local"]);
      expect(cli.exitCode).toBe(1);
      expect(`${cli.stdout}\n${cli.stderr}`).toContain("FORBIDDEN_SUPABASE_PROJECT");
      expect(`${cli.stdout}\n${cli.stderr}`).not.toContain(PROD_REF);
      expect(`${cli.stdout}\n${cli.stderr}`).not.toContain(PROD_SECRET);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. rejects mismatched EXPECTED_SUPABASE_PROJECT_REF across --check, --once, and --poll before DB client init", async () => {
    const worker = await importWorker();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-guard-wrong-ref-"));

    try {
      await fsp.writeFile(
        path.join(tmpDir, ".env.staging.local"),
        [
          `SUPABASE_URL=${STAGING_URL}`,
          `SUPABASE_SECRET_KEY=${STAGING_SECRET}`,
          `EXPECTED_SUPABASE_PROJECT_REF=${WRONG_EXPECTED_REF}`,
          `FORBIDDEN_SUPABASE_PROJECT_REF=${PROD_REF}`,
        ].join("\n"),
        "utf8"
      );

      for (const modeArg of ["--check", "--once", "--poll=10"]) {
        const createSupabaseClientSpy = vi.fn();
        const createQueueAdapterSpy = vi.fn();
        const output: string[] = [];

        const res = await worker.runWorkerStartup({
          argv: [modeArg, "--env-file=.env.staging.local"],
          cwd: tmpDir,
          env: {},
          checkBinaryFn: async () => ({
            available: true,
            binaryPath: "ffmpeg",
            version: "ffmpeg version 9.1-test",
          }),
          resolveFontFn: () => "C:\\Windows\\Fonts\\arial.ttf",
          createSupabaseClientFn: createSupabaseClientSpy,
          createQueueAdapterFn: createQueueAdapterSpy,
          log: (m: string) => output.push(m),
          warn: (m: string) => output.push(m),
          errorLog: (m: string) => output.push(m),
        });

        expect(res.exitCode).toBe(1);
        expect(res.code).toBe("SUPABASE_PROJECT_REF_MISMATCH");
        expect(res.clientInitialized).toBe(false);
        expect(createSupabaseClientSpy).not.toHaveBeenCalled();
        expect(createQueueAdapterSpy).not.toHaveBeenCalled();

        const joined = output.join("\n");
        expect(joined).toContain("stag****0xyz");
        expect(joined).toContain("othe****55qq");
        expect(joined).not.toContain(STAGING_REF);
        expect(joined).not.toContain(WRONG_EXPECTED_REF);
        expect(joined).not.toContain(STAGING_SECRET);
      }

      const cli = await runWorkerCheckSubprocess(tmpDir, ["--env-file=.env.staging.local"]);
      expect(cli.exitCode).toBe(1);
      expect(`${cli.stdout}\n${cli.stderr}`).toContain("SUPABASE_PROJECT_REF_MISMATCH");
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. fails closed when EXPECTED_SUPABASE_PROJECT_REF is missing, empty, or whitespace (prevents silent Production fallback)", async () => {
    const worker = await importWorker();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-guard-empty-ref-"));

    try {
      // Case 4a: Explicit staging file with empty EXPECTED_SUPABASE_PROJECT_REF
      await fsp.writeFile(
        path.join(tmpDir, ".env.staging.local"),
        [
          `SUPABASE_URL=${STAGING_URL}`,
          `SUPABASE_SECRET_KEY=${STAGING_SECRET}`,
          `EXPECTED_SUPABASE_PROJECT_REF=   `,
        ].join("\n"),
        "utf8"
      );

      for (const modeArg of ["--check", "--once", "--poll=10"]) {
        const createSupabaseClientSpy = vi.fn();
        const res = await worker.runWorkerStartup({
          argv: [modeArg, "--env-file=.env.staging.local"],
          cwd: tmpDir,
          env: {},
          checkBinaryFn: async () => ({
            available: true,
            binaryPath: "ffmpeg",
            version: "ffmpeg version 9.1-test",
          }),
          resolveFontFn: () => "C:\\Windows\\Fonts\\arial.ttf",
          createSupabaseClientFn: createSupabaseClientSpy,
          log: () => {},
          warn: () => {},
          errorLog: () => {},
        });

        expect(res.exitCode).toBe(1);
        expect(res.code).toBe("MISSING_EXPECTED_PROJECT_REF");
        expect(res.clientInitialized).toBe(false);
        expect(createSupabaseClientSpy).not.toHaveBeenCalled();
      }

      // Case 4b: Default invocation WITHOUT --env-file when .env.local has Production URL & NO EXPECTED_SUPABASE_PROJECT_REF
      // MUST fail closed instead of silently connecting to Production!
      await fsp.writeFile(
        path.join(tmpDir, ".env.local"),
        [`SUPABASE_URL=${PROD_URL}`, `SUPABASE_SECRET_KEY=${PROD_SECRET}`].join("\n"),
        "utf8"
      );

      for (const modeArg of ["--check", "--once", "--poll=10"]) {
        const createSupabaseClientSpy = vi.fn();
        const res = await worker.runWorkerStartup({
          argv: [modeArg],
          cwd: tmpDir,
          env: {},
          checkBinaryFn: async () => ({
            available: true,
            binaryPath: "ffmpeg",
            version: "ffmpeg version 9.1-test",
          }),
          resolveFontFn: () => "C:\\Windows\\Fonts\\arial.ttf",
          createSupabaseClientFn: createSupabaseClientSpy,
          log: () => {},
          warn: () => {},
          errorLog: () => {},
        });

        expect(res.exitCode).toBe(1);
        expect(res.code).toBe("MISSING_EXPECTED_PROJECT_REF");
        expect(res.clientInitialized).toBe(false);
        expect(createSupabaseClientSpy).not.toHaveBeenCalled();
      }

      const cli = await runWorkerCheckSubprocess(tmpDir, []);
      expect(cli.exitCode).toBe(1);
      expect(`${cli.stdout}\n${cli.stderr}`).toContain("MISSING_EXPECTED_PROJECT_REF");
      expect(`${cli.stdout}\n${cli.stderr}`).not.toContain(PROD_REF);
      expect(`${cli.stdout}\n${cli.stderr}`).not.toContain(PROD_SECRET);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("5. fails closed when --env-file does not exist, is empty, or is duplicated — NEVER falls back to .env.local", async () => {
    const worker = await importWorker();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-guard-missing-file-"));

    try {
      // Valid .env.local present in cwd — MUST NOT be read when --env-file fails!
      await fsp.writeFile(
        path.join(tmpDir, ".env.local"),
        [
          `SUPABASE_URL=${PROD_URL}`,
          `SUPABASE_SECRET_KEY=${PROD_SECRET}`,
          `EXPECTED_SUPABASE_PROJECT_REF=${PROD_REF}`,
          `WORKER_ID=leaked-from-env-local`,
        ].join("\n"),
        "utf8"
      );

      const invalidInvocations: Array<{ args: string[]; expectedCode: string }> = [
        { args: ["--env-file=.env.staging.local"], expectedCode: "ENV_FILE_NOT_FOUND" },
        { args: ["--env-file", ".env.staging.missing"], expectedCode: "ENV_FILE_NOT_FOUND" },
        { args: ["--env-file="], expectedCode: "INVALID_ENV_FILE" },
        { args: ["--env-file"], expectedCode: "INVALID_ENV_FILE" },
        {
          args: ["--env-file=.env.staging.local", "--env-file=.env.local"],
          expectedCode: "INVALID_ENV_FILE",
        },
      ];

      for (const { args, expectedCode } of invalidInvocations) {
        for (const modeArg of ["--check", "--once", "--poll=10"]) {
          const envBag: Record<string, string | undefined> = {};
          const createSupabaseClientSpy = vi.fn();
          const res = await worker.runWorkerStartup({
            argv: [modeArg, ...args],
            cwd: tmpDir,
            env: envBag,
            createSupabaseClientFn: createSupabaseClientSpy,
            log: () => {},
            warn: () => {},
            errorLog: () => {},
          });

          expect(res.exitCode).toBe(1);
          expect(res.code).toBe(expectedCode);
          expect(res.envLoad?.fallbackToEnvLocalBlocked).toBe(true);
          expect(res.clientInitialized).toBe(false);
          expect(createSupabaseClientSpy).not.toHaveBeenCalled();
          // Prove zero keys leaked from .env.local
          expect(envBag.SUPABASE_URL).toBeUndefined();
          expect(envBag.SUPABASE_SECRET_KEY).toBeUndefined();
          expect(envBag.WORKER_ID).toBeUndefined();
        }
      }

      // 1) Passing `--` before script args invokes worker's own missing-file guard (exact exit code 1)
      const cliWorkerGuard = await runWorkerCheckSubprocess(tmpDir, [
        "--",
        "--env-file=.env.staging.local",
      ]);
      expect(cliWorkerGuard.exitCode).toBe(1);
      expect(`${cliWorkerGuard.stdout}\n${cliWorkerGuard.stderr}`).toContain("tidak ditemukan");
      expect(`${cliWorkerGuard.stdout}\n${cliWorkerGuard.stderr}`).not.toContain(PROD_REF);

      // 2) Without `--` on Node 24+, Node's own pre-parser ALSO fails closed with non-zero exit code (9)
      //    and never executes or falls back to .env.local
      const cliDirect = await runWorkerCheckSubprocess(tmpDir, ["--env-file=.env.staging.local"]);
      expect(cliDirect.exitCode).not.toBe(0);
      expect(`${cliDirect.stdout}\n${cliDirect.stderr}`).not.toContain(PROD_REF);
      expect(`${cliDirect.stdout}\n${cliDirect.stderr}`).not.toContain(PROD_SECRET);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("6. proves .env.local is NEVER used as fallback for missing keys when --env-file is provided", async () => {
    const worker = await importWorker();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "shaa-guard-no-fallback-"));

    try {
      // .env.local holds Production URL + secret
      await fsp.writeFile(
        path.join(tmpDir, ".env.local"),
        [
          `SUPABASE_URL=${PROD_URL}`,
          `SUPABASE_SECRET_KEY=${PROD_SECRET}`,
          `EXPECTED_SUPABASE_PROJECT_REF=${PROD_REF}`,
          `WORKER_ID=from-env-local-prod`,
        ].join("\n"),
        "utf8"
      );

      // .env.staging.local intentionally omits SUPABASE_URL and SUPABASE_SECRET_KEY
      await fsp.writeFile(
        path.join(tmpDir, ".env.staging.local"),
        [`EXPECTED_SUPABASE_PROJECT_REF=${STAGING_REF}`, `FORBIDDEN_SUPABASE_PROJECT_REF=${PROD_REF}`].join(
          "\n"
        ),
        "utf8"
      );

      for (const modeArg of ["--check", "--once", "--poll=10"]) {
        const envBag: Record<string, string | undefined> = {};
        const createSupabaseClientSpy = vi.fn();
        const res = await worker.runWorkerStartup({
          argv: [modeArg, "--env-file=.env.staging.local"],
          cwd: tmpDir,
          env: envBag,
          checkBinaryFn: async () => ({
            available: true,
            binaryPath: "ffmpeg",
            version: "ffmpeg version 9.1-test",
          }),
          resolveFontFn: () => "C:\\Windows\\Fonts\\arial.ttf",
          createSupabaseClientFn: createSupabaseClientSpy,
          log: () => {},
          warn: () => {},
          errorLog: () => {},
        });

        expect(res.exitCode).toBe(1);
        expect(res.code).toBe("MISSING_SUPABASE_URL");
        expect(res.clientInitialized).toBe(false);
        expect(createSupabaseClientSpy).not.toHaveBeenCalled();
        expect(envBag.SUPABASE_URL).toBeUndefined();
        expect(envBag.SUPABASE_SECRET_KEY).toBeUndefined();
        expect(envBag.WORKER_ID).toBeUndefined();
      }

      // Also verify Node native `node --env-file=.env.staging.local scripts/ffmpeg-worker.mjs --check`
      // strictly blocks `.env.local` fallback via `process.execArgv` detection!
      const cliNodeNative = await runWorkerCheckSubprocess(
        tmpDir,
        [],
        ["--env-file=.env.staging.local"]
      );
      expect(cliNodeNative.exitCode).toBe(1);
      const nativeOut = `${cliNodeNative.stdout}\n${cliNodeNative.stderr}`;
      expect(nativeOut).toContain("node --env-file (.env.local disabled)");
      expect(nativeOut).toContain("MISSING_SUPABASE_URL");
      expect(nativeOut).not.toContain(PROD_REF);
      expect(nativeOut).not.toContain(PROD_SECRET);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("7. validates URL parsing, ref masking, forbidden URL normalization, secret redaction, and safe --mock-self-test compatibility", async () => {
    const worker = await importWorker();

    // Masking never leaks full refs
    expect(worker.maskSupabaseProjectRef("")).toBe("(none)");
    expect(worker.maskSupabaseProjectRef("abcd")).toBe("****");
    expect(worker.maskSupabaseProjectRef("abcd1234")).toBe("ab****34");
    expect(worker.maskSupabaseProjectRef(STAGING_REF)).toBe("stag****0xyz");
    expect(worker.maskSupabaseProjectRef(STAGING_REF)).not.toContain(STAGING_REF);

    // URL extraction accepts valid hosted Supabase HTTPS URLs and rejects invalid/non-Supabase URLs
    expect(worker.extractSupabaseProjectRef(`${STAGING_URL}/rest/v1/`).projectRef).toBe(STAGING_REF);
    expect(worker.extractSupabaseProjectRef("http://stagref1234567890xyz.supabase.co").ok).toBe(false);
    expect(worker.extractSupabaseProjectRef("https://evil.example.com").ok).toBe(false);
    expect(worker.extractSupabaseProjectRef("not-a-url").ok).toBe(false);

    // FORBIDDEN_SUPABASE_PROJECT_REF accepts full Supabase URLs too (cannot bypass with URL syntax)
    const forbiddenViaUrl = worker.validateSupabaseTargetGuard({
      SUPABASE_URL: PROD_URL,
      SUPABASE_SECRET_KEY: PROD_SECRET,
      EXPECTED_SUPABASE_PROJECT_REF: PROD_REF,
      FORBIDDEN_SUPABASE_PROJECT_REF: `${PROD_URL}/rest/v1/`,
    });
    expect(forbiddenViaUrl.ok).toBe(false);
    expect(forbiddenViaUrl.code).toBe("FORBIDDEN_SUPABASE_PROJECT");

    // Malformed FORBIDDEN_SUPABASE_PROJECT_REF fails closed
    const invalidForbidden = worker.validateSupabaseTargetGuard({
      SUPABASE_URL: STAGING_URL,
      SUPABASE_SECRET_KEY: STAGING_SECRET,
      EXPECTED_SUPABASE_PROJECT_REF: STAGING_REF,
      FORBIDDEN_SUPABASE_PROJECT_REF: "not valid !!!",
    });
    expect(invalidForbidden.ok).toBe(false);
    expect(invalidForbidden.code).toBe("INVALID_FORBIDDEN_PROJECT_REF");

    // Invalid EXPECTED_SUPABASE_PROJECT_REF format (e.g. URL instead of ref) fails closed
    const invalidExpected = worker.validateSupabaseTargetGuard({
      SUPABASE_URL: STAGING_URL,
      SUPABASE_SECRET_KEY: STAGING_SECRET,
      EXPECTED_SUPABASE_PROJECT_REF: STAGING_URL,
    });
    expect(invalidExpected.ok).toBe(false);
    expect(invalidExpected.code).toBe("INVALID_EXPECTED_PROJECT_REF");

    // Secret redaction covers Supabase publishable & secret keys + provider keys
    const redacted = worker.sanitizeSecrets(
      `err ${STAGING_SECRET} sb_publishable_dummy_1234567890 kios_live_abc123456789 Bearer token1234567890`
    );
    expect(redacted).not.toContain(STAGING_SECRET);
    expect(redacted).not.toContain("sb_publishable_dummy_1234567890");
    expect(redacted).not.toContain("kios_live_abc123456789");
    expect(redacted).not.toContain("token1234567890");

    // --mock-self-test remains 100% compatible without Supabase env vars or .env.local
    const mockRes = await worker.runWorkerStartup({
      argv: ["--mock-self-test"],
      cwd: os.tmpdir(),
      env: {},
      log: () => {},
      warn: () => {},
      errorLog: () => {},
    });
    expect(mockRes.exitCode).toBe(0);
    expect(mockRes.mode).toBe("mock_self_test");
    expect(fsSync.existsSync(path.join(process.cwd(), ".env.staging.local"))).toBe(false);
  });
});
