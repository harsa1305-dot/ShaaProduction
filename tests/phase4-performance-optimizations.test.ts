import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AVAILABLE_GENRES as CONST_GENRES,
  resolveEffectiveCastSelection as constResolveCast,
} from "@/lib/creative/constants";
import {
  AVAILABLE_GENRES as REEXPORT_GENRES,
  resolveEffectiveCastSelection as reexportResolveCast,
} from "@/lib/creative/types";
import {
  getAuditionScriptForCharacter as presetGetScript,
  getAvailableNpcVoicePresets as presetGetNpcPresets,
  PAID_VOICE_GENERATION_ENABLED,
  resolveVoiceForEpisode as presetResolveVoice,
} from "@/lib/voice/presets";
import {
  getAuditionScriptForCharacter as serviceGetScript,
  getAvailableNpcVoicePresets as serviceGetNpcPresets,
  resolveVoiceForEpisode as serviceResolveVoice,
} from "@/lib/voice/voice-service";
import { PAID_VIDEO_GENERATION_ENABLED } from "@/lib/video/types";
import { checkFfmpegAvailability } from "@/lib/worker/ffmpeg-assembler";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\r\n]*/g, "");
}

describe("Phase 4 Safe Performance Optimization Regressions", () => {
  it("keeps zero-zod client-safe modules free of zod runtime imports", () => {
    const creativeConstants = readSrc("src/lib/creative/constants.ts");
    const voicePresets = readSrc("src/lib/voice/presets.ts");

    expect(creativeConstants).not.toMatch(/from\s+["']zod["']/);
    expect(voicePresets).not.toMatch(/from\s+["']zod["']/);
  });

  it("ensures heavy client components avoid runtime imports from zod-heavy modules/barrels", () => {
    const wizard = readSrc("src/components/CreateProjectWizard.tsx");
    const review = readSrc("src/components/CreativeReviewClient.tsx");
    const voiceStudio = readSrc("src/components/VoiceAuditionStudio.tsx");

    expect(wizard).toMatch(/from\s+["']@\/lib\/creative\/constants["']/);
    expect(wizard).not.toMatch(/import\s+\{[^}]*\bAVAILABLE_GENRES\b[^}]*\}\s+from\s+["']@\/lib\/creative\/types["']/);

    expect(review).toMatch(/from\s+["']@\/lib\/creative\/constants["']/);
    expect(review).not.toMatch(/import\s+\{[^}]*\bresolveEffectiveCastSelection\b[^}]*\}\s+from\s+["']@\/lib\/creative\/types["']/);

    expect(voiceStudio).toMatch(/from\s+["']@\/lib\/voice\/presets["']/);
    expect(voiceStudio).not.toMatch(/from\s+["']@\/lib\/voice["']/);
  });

  it("preserves exact backward-compatible re-exports between pure helpers and server modules", () => {
    expect(REEXPORT_GENRES).toBe(CONST_GENRES);
    expect(reexportResolveCast).toBe(constResolveCast);
    expect(serviceGetNpcPresets).toBe(presetGetNpcPresets);
    expect(serviceResolveVoice).toBe(presetResolveVoice);
    expect(serviceGetScript).toBe(presetGetScript);

    expect(constResolveCast({ presenterSlug: null, mainCastSlugs: ["Vara", "yuji", "vara"] })).toEqual({
      presenterSlug: null,
      presenterSlugs: [],
      mainCastSlugs: ["vara", "yuji"],
    });
    expect(presetGetScript("neoz", "character_script").length).toBeGreaterThan(20);
  });

  it("lazy-loads VoiceAuditionStudio, TimelineEditor, and ProviderBalanceMonitorCard via next/dynamic", () => {
    const prodClient = readSrc("src/components/ProductionRoomClient.tsx");
    const voiceLazy = readSrc("src/components/VoiceAuditionStudioLazy.tsx");
    const balanceLazy = readSrc("src/components/ProviderBalanceMonitorLazy.tsx");
    const reviewPage = readSrc("src/app/(studio)/review/page.tsx");
    const settingsPage = readSrc("src/app/(studio)/settings/page.tsx");
    const usagePage = readSrc("src/app/(studio)/usage/page.tsx");

    expect(prodClient).toMatch(/import\s+dynamic\s+from\s+["']next\/dynamic["']/);
    expect(prodClient).not.toMatch(/import\s+\{\s*TimelineEditor\s*\}\s+from\s+["']\.\/TimelineEditor["']/);

    expect(voiceLazy).toMatch(/IntersectionObserver/);
    expect(voiceLazy).toMatch(/import\(["']\.\/VoiceAuditionStudio["']\)/);
    expect(balanceLazy).toMatch(/import\(["']\.\/ProviderBalanceMonitorCard["']\)/);

    expect(reviewPage).toContain("VoiceAuditionStudioLazy");
    expect(settingsPage).toContain("ProviderBalanceMonitorLazy");
    expect(usagePage).toContain("ProviderBalanceMonitorLazy");
  });

  it("keeps paid generation safety flags strictly disabled ($0.00 / Rp 0)", () => {
    expect(PAID_VIDEO_GENERATION_ENABLED).toBe(false);
    expect(PAID_VOICE_GENERATION_ENABLED).toBe(false);
  });

  it("fast-returns available=false for checkFfmpegAvailability on Vercel Serverless without spawning ffmpeg", async () => {
    const prev = process.env.VERCEL;
    process.env.VERCEL = "1";
    try {
      const res = await checkFfmpegAvailability("ffmpeg");
      expect(res.available).toBe(false);
      expect(res.binaryPath).toBe("ffmpeg");
      expect(res.versionLine).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prev;
    }
  });

  it("keeps per-request React.cache() only (no shared cross-request owner data cache)", () => {
    const serverTs = readSrc("src/lib/supabase/server.ts");
    const studioService = readSrc("src/lib/supabase/studio-service.ts");
    const voiceRepo = readSrc("src/lib/voice/voice-repository.ts");
    const creativeRepo = readSrc("src/lib/creative/creative-repository.ts");

    for (const content of [serverTs, studioService, voiceRepo, creativeRepo]) {
      expect(content).toContain('from "react"');
      expect(content).not.toMatch(/unstable_cache|force-cache|s-maxage/);
    }
    expect(studioService).toContain("createSignedUrls");
    expect(studioService).toContain("loadOwnerCostRecords");
  });

  it("ensures proxy.ts keeps auth enforcement while fast-pathing public /api/health", () => {
    const proxyTs = readSrc("src/proxy.ts");
    expect(proxyTs).toMatch(/if\s*\(pathname\s*===\s*["']\/api\/health["']\)/);
    expect(proxyTs).toContain("supabase.auth.getClaims()");
    expect(proxyTs).toContain("Unauthorized — studio owner session required.");
  });

  it("validates optional SQL migration 000009 is strictly additive, idempotent, and lock-safe", () => {
    const rawSql = readSrc(
      "supabase/migrations/20261206000009_phase4_performance_indexes.sql"
    );
    const executable = stripSqlComments(rawSql);
    const lower = executable.toLowerCase();

    const createIndexMatches =
      executable.match(/create\s+index\s+(?:concurrently\s+)?if\s+not\s+exists\s+idx_/gi) ?? [];
    expect(createIndexMatches.length).toBe(5);
    expect(executable).toContain("idx_projects_user_updated");
    expect(executable).toContain("idx_series_user_updated");
    expect(executable).toContain("idx_storyboards_user_project_panel");
    expect(executable).toContain("idx_approvals_user_project_created");
    expect(executable).toContain("idx_environments_user_project");

    // Lock safety: preflight guard + per-index isolated short transactions with fail-fast timeouts
    expect(lower).toContain("to_regclass");
    expect((lower.match(/\bset\s+local\s+lock_timeout\s*=/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect((lower.match(/\bset\s+local\s+statement_timeout\s*=/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect((lower.match(/\bbegin\s*;/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect((lower.match(/\bcommit\s*;/g) ?? []).length).toBeGreaterThanOrEqual(5);

    expect(executable).not.toMatch(/\b(drop|truncate|alter|delete|update|insert|grant|revoke)\b/i);
  });
});
