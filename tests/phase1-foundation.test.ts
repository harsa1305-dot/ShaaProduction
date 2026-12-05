import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getStudioConfigStatus,
  normalizeSupabaseUrl,
  PROVIDER_ENDPOINTS,
  REQUIRED_ENV_KEYS,
  sanitizeSecrets,
} from "@/lib/env";
import { DICTIONARIES } from "@/lib/i18n/dictionaries";
import { OFFICIAL_MASCOTS, getOfficialMascot } from "@/lib/mascots/official-mascots";

describe("Phase 1 — Environment Variables & Security", () => {
  it("enforces strictly the 7 agreed environment variables from Bagian 4", () => {
    expect([...REQUIRED_ENV_KEYS]).toEqual([
      "SUPABASE_URL",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SECRET_KEY",
      "DEEPSEEK_API_KEY",
      "DEEPSEEK_MODEL",
      "MINIMAX_API_KEY",
      "MINIMAX_MODEL",
    ]);
  });

  it("hardcodes verified Sumopod and KiosAPI base URLs in backend", () => {
    expect(PROVIDER_ENDPOINTS.sumopod.baseUrl).toBe("https://ai.sumopod.com/v1");
    expect(PROVIDER_ENDPOINTS.kiosapi.baseUrl).toBe("https://kiosapi.com/v1");
    expect(PROVIDER_ENDPOINTS.kiosapi.videos).toBe("https://kiosapi.com/v1/videos");
  });

  it("normalizes SUPABASE_URL if /rest/v1/ suffix is accidentally included", () => {
    expect(
      normalizeSupabaseUrl("https://example.supabase.co/rest/v1/")
    ).toBe("https://example.supabase.co");
    expect(normalizeSupabaseUrl("https://example.supabase.co/")).toBe(
      "https://example.supabase.co"
    );
  });

  it("never exposes secret values in getStudioConfigStatus()", () => {
    const fakeSecrets = {
      SUPABASE_URL: "https://demo.supabase.co/rest/v1/",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_demo_1234567890",
      SUPABASE_SECRET_KEY: "sb_secret_super_sensitive_99999999",
      DEEPSEEK_API_KEY: "sk-sumopod-secret-abcdef123456",
      DEEPSEEK_MODEL: "deepseek-flash",
      MINIMAX_API_KEY: "sk-kiosapi-secret-xyz987654321",
      MINIMAX_MODEL: "MiniMax-H3",
    };

    const status = getStudioConfigStatus(fakeSecrets);
    const serialized = JSON.stringify(status);

    expect(status.allReady).toBe(true);
    expect(serialized).not.toContain(fakeSecrets.SUPABASE_SECRET_KEY);
    expect(serialized).not.toContain(fakeSecrets.SUPABASE_PUBLISHABLE_KEY);
    expect(serialized).not.toContain(fakeSecrets.DEEPSEEK_API_KEY);
    expect(serialized).not.toContain(fakeSecrets.MINIMAX_API_KEY);
    expect(serialized).toContain("https://demo.supabase.co");
    expect(serialized).toContain("MiniMax-H3");
  });

  it("redacts API keys and bearer tokens via sanitizeSecrets()", () => {
    const raw =
      "Request failed with Authorization: Bearer sk-abc1234567890 and sb_secret_test9876543210";
    const cleaned = sanitizeSecrets(raw);

    expect(cleaned).not.toContain("sk-abc1234567890");
    expect(cleaned).not.toContain("sb_secret_test9876543210");
    expect(cleaned).toContain("[REDACTED");
  });
});

describe("Phase 1 — Official Mascots Canon (Neoz, Vara, Yuji)", () => {
  it("defines exactly 3 official mascots with canonical identities", () => {
    expect(OFFICIAL_MASCOTS).toHaveLength(3);
    expect(OFFICIAL_MASCOTS.map((m) => m.slug)).toEqual(["neoz", "vara", "yuji"]);

    const neoz = getOfficialMascot("neoz");
    const vara = getOfficialMascot("vara");
    const yuji = getOfficialMascot("yuji");

    expect(neoz.gender).toBe("male");
    expect(vara.gender).toBe("female");
    expect(yuji.gender).toBe("male");

    for (const mascot of [neoz, vara, yuji]) {
      expect(mascot.voiceBaseline.pitch.length).toBeGreaterThan(3);
      expect(mascot.voiceBaseline.laughStyle.length).toBeGreaterThan(3);
      expect(mascot.personality.id.length).toBeGreaterThanOrEqual(5);
      expect(mascot.personality.en.length).toBeGreaterThanOrEqual(5);
    }
  });
});

describe("Phase 1 — Bilingual Dictionaries & Brand Identity", () => {
  it("preserves brand identity across both Indonesian and English dictionaries", () => {
    for (const lang of ["id", "en"] as const) {
      const d = DICTIONARIES[lang];
      expect(d.brand.name).toBe("SHAA Productions");
      expect(d.brand.videoMark).toBe("ShaaProduction");
      expect(d.brand.tagline).toBe("Ideas into Extraordinary Stories.");
      expect(d.nav.dashboard).toBe("Dashboard");
      expect(d.nav.create).toBe("Create New Anime");
      expect(d.nav.review).toBe("Creative Review");
      expect(d.nav.production).toBe("Production Room");
      expect(d.nav.usage).toBe("Usage & Cost");
      expect(d.nav.settings).toBe("Settings");
    }
  });
});

describe("Phase 1 — Supabase SQL Migration Security & Schema Integrity", () => {
  const migrationPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261206000001_phase1_foundation.sql"
  );
  const sql = fs.readFileSync(migrationPath, "utf8");

  it("defines all 20 required tables from Bagian 27", () => {
    const requiredTables = [
      "users",
      "user_settings",
      "series",
      "projects",
      "episodes",
      "scripts",
      "research_sources",
      "characters",
      "character_references",
      "voice_profiles",
      "environments",
      "scenes",
      "storyboards",
      "approvals",
      "production_jobs",
      "video_assets",
      "audio_assets",
      "subtitles",
      "cost_records",
      "provider_logs",
    ];

    for (const table of requiredTables) {
      expect(sql).toContain(`create table if not exists public.${table}`);
    }
  });

  it("enforces strict RLS, revokes public & anon access before granting authenticated, and avoids deprecated auth.role()", () => {
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("revoke all on table public.%I from public");
    expect(sql).toContain("revoke all on table public.%I from anon");
    expect(sql.indexOf("revoke all on table public.%I from public")).toBeLessThan(
      sql.indexOf("grant select, insert, update, delete on table public.%I to authenticated")
    );
    expect(sql).toContain("to authenticated");
    expect(sql).toContain("(select auth.uid())");
    expect(sql).toContain("with check");
    expect(sql).not.toContain("auth.role()");
  });

  it("enforces single active series, TikTok 5-episode max, and 6 private Storage buckets", () => {
    expect(sql).toContain("idx_series_one_active_per_user");
    expect(sql).toContain("platform <> 'tiktok' or target_episodes <= 5");

    for (const bucket of [
      "mascots",
      "references",
      "clips",
      "audio",
      "subtitles",
      "exports",
    ]) {
      expect(sql).toContain(`'${bucket}'`);
    }
    expect(sql).toContain("shaa_storage_update_own");
  });
});
