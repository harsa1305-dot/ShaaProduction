import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildCreativeStoryMessages } from "@/lib/creative/creative-service";
import type { ProjectSummaryRecord } from "@/lib/creative/types";
import type { DeepSeekCompletionResult } from "@/lib/providers/sumopod-deepseek";
import {
  assertSafePublicWebUrl,
  executeAutonomousWebSearch,
  isPrivateOrReservedIp,
  readAutonomousWebpage,
  runAutonomousDeepSeekResearch,
} from "@/lib/research";

function makeUsage(tokens = 250) {
  return {
    promptTokens: Math.floor(tokens * 0.6),
    cachedPromptTokens: 0,
    completionTokens: Math.ceil(tokens * 0.4),
    totalTokens: tokens,
    estimatedCostUsd: 0.00012,
  };
}

describe("Phase 13 — Autonomous DeepSeek Internet Research", () => {
  it("blocks private, loopback, metadata, DNS-rebinding, and unsafe redirect URLs (SSRF guard)", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("10.12.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.44")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);

    await expect(assertSafePublicWebUrl("http://localhost:3000/secret")).rejects.toThrow(
      /localhost/i
    );
    await expect(assertSafePublicWebUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow(
      /private|reserved/i
    );
    await expect(assertSafePublicWebUrl("file:///etc/passwd")).rejects.toThrow(/scheme/i);

    // DNS resolving to private IP must be rejected before any fetch
    await expect(
      assertSafePublicWebUrl("https://evil-rebind.example/page", async () => [
        { address: "10.0.0.8" },
      ])
    ).rejects.toThrow(/private|reserved/i);

    // Redirect hop pointing to internal cloud metadata IP must be blocked
    const fetchMock = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      })
    ) as unknown as typeof fetch;

    const redirectResult = await readAutonomousWebpage("https://public-news.example/article", {
      fetchImpl: fetchMock,
      dnsLookupImpl: async () => [{ address: "93.184.216.34" }],
    });
    expect(redirectResult.ok).toBe(false);
    expect(redirectResult.error).toMatch(/SSRF|private|reserved/i);
  });

  it("honestly skips anti-bot/CAPTCHA gated pages without bypassing", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        "<html><head><title>Just a moment...</title></head><body>Cloudflare verify you are human</body></html>",
        { status: 403, headers: { "content-type": "text/html" } }
      )
    ) as unknown as typeof fetch;

    const res = await readAutonomousWebpage("https://gated-site.example/story", {
      fetchImpl: fetchMock,
      dnsLookupImpl: async () => [{ address: "93.184.216.34" }],
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/anti-bot|CAPTCHA/i);
  });

  it("uses self-hosted SearXNG JSON API when configured and falls back cleanly to open APIs when unavailable", async () => {
    // 1. Primary SearXNG success
    const searxFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      expect(s).toContain("https://searx.private.example/search");
      expect(s).toContain("format=json");
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "Whoosh High-Speed Rail Overview",
              url: "https://en.wikipedia.org/wiki/Jakarta%E2%80%93Bandung_high-speed_railway?utm_source=test",
              content: "Indonesia's first high-speed railway operating at 350 km/h.",
              engines: ["duckduckgo", "wikipedia"],
            },
            {
              title: "KCIC Official Operations",
              url: "https://kcic.co.id/en/about",
              content: "KCIC operates Whoosh connecting Jakarta and Bandung.",
              engines: ["brave"],
            },
            {
              title: "Antara News Whoosh Milestone",
              url: "https://en.antaranews.com/news/whoosh-passengers",
              content: "Passenger ridership milestones across Java.",
              engines: ["bing"],
            },
            {
              title: "Reuters Southeast Asia Rail",
              url: "https://www.reuters.com/world/asia-pacific/indonesia-whoosh",
              content: "Regional infrastructure impact analysis.",
              engines: ["duckduckgo"],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const primaryRes = await executeAutonomousWebSearch(
      { query: "Whoosh Jakarta Bandung high speed rail", language: "en", limit: 6 },
      { searxngBaseUrl: "https://searx.private.example", fetchImpl: searxFetch }
    );
    expect(primaryRes.usedSearxng).toBe(true);
    expect(primaryRes.enginesSucceeded).toContain("searxng");
    expect(primaryRes.results.length).toBe(4);
    // UTM tracking stripped cleanly
    expect(primaryRes.results[0]!.url).not.toContain("utm_source");

    // 2. Fallback when SearXNG fails: Bing News RSS URL decoding + Wikipedia + OpenAlex
    const fallbackFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("searx.down.example")) {
        return new Response("502 Bad Gateway", { status: 502 });
      }
      if (s.includes("bing.com/news/search")) {
        return new Response(
          `<rss><channel><item>
            <title>Whoosh Reaches New Ridership Record</title>
            <link>https://www.bing.com/news/apiclick.aspx?url=https%3A%2F%2Fwww.kompas.com%2Fwhoosh-record</link>
            <description>Whoosh connects Halim and Tegalluar in under 45 minutes.</description>
            <pubDate>Thu, 10 Dec 2026 08:00:00 GMT</pubDate>
          </item></channel></rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml" } }
        );
      }
      if (s.includes("wikipedia.org/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              search: [
                {
                  title: "Kereta Cepat Jakarta-Bandung",
                  snippet: "Kereta cepat pertama di Asia Tenggara dengan kecepatan 350 km/jam.",
                  timestamp: "2026-12-01T00:00:00Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const fbRes = await executeAutonomousWebSearch(
      { query: "Kereta Cepat Whoosh", language: "id", limit: 6 },
      { searxngBaseUrl: "https://searx.down.example", fetchImpl: fallbackFetch }
    );
    expect(fbRes.usedSearxng).toBe(false);
    expect(fbRes.warnings.some((w) => /SearXNG/i.test(w))).toBe(true);
    expect(fbRes.results.some((r) => r.url === "https://www.kompas.com/whoosh-record")).toBe(
      true
    );
    expect(fbRes.results.some((r) => r.engine === "wikipedia_id")).toBe(true);
  });

  it("skips mandatory web search for Entertainment content unless forceResearch is true", async () => {
    const adapterSpy = vi.fn();
    const res = await runAutonomousDeepSeekResearch(
      {
        topic: "Neoz dan Yuji tersesat di festival lampion fantasi",
        contentType: "entertainment",
        language: "id",
      },
      { adapter: { createChatCompletion: adapterSpy } }
    );

    expect(res.researchPerformed).toBe(false);
    expect(res.queriesExecuted).toEqual([]);
    expect(adapterSpy).not.toHaveBeenCalled();
  });

  it("executes bounded Search -> Read -> Expand -> Verify -> Synthesize loop and strips hallucinated URLs", async () => {
    const searchUrl1 = "https://id.wikipedia.org/wiki/Kereta_Cepat_Whoosh";
    const searchUrl2 = "https://www.antaranews.com/berita/whoosh-2026";
    const hallucinatedUrl = "https://fake-invented-source.example/never-returned";

    let turnIndex = 0;
    const mockAdapter = {
      createChatCompletion: vi.fn(
        async (): Promise<DeepSeekCompletionResult> => {
          turnIndex += 1;
          if (turnIndex === 1) {
            return {
              id: "t1",
              model: "deepseek-v4-flash",
              content: "",
              reasoningContent: "Need to search both overview and latest news.",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "call_s1",
                  type: "function",
                  function: {
                    name: "web_search",
                    arguments: JSON.stringify({
                      query: "Kereta Cepat Whoosh Jakarta Bandung sejarah kecepatan",
                      language: "id",
                      focus: "general",
                    }),
                  },
                },
              ],
              usage: makeUsage(220),
              durationMs: 120,
            };
          }
          if (turnIndex === 2) {
            return {
              id: "t2",
              model: "deepseek-v4-flash",
              content: "",
              reasoningContent: "Open both returned sources and run expansion news query.",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "call_r1",
                  type: "function",
                  function: {
                    name: "read_webpage",
                    arguments: JSON.stringify({ url: searchUrl1 }),
                  },
                },
                {
                  id: "call_r2",
                  type: "function",
                  function: {
                    name: "read_webpage",
                    arguments: JSON.stringify({ url: searchUrl2 }),
                  },
                },
                {
                  id: "call_s2",
                  type: "function",
                  function: {
                    name: "web_search",
                    arguments: JSON.stringify({
                      query: "Whoosh KCIC ridership statistics 2025 2026",
                      language: "en",
                      focus: "news",
                    }),
                  },
                },
              ],
              usage: makeUsage(340),
              durationMs: 150,
            };
          }
          return {
            id: "t3",
            model: "deepseek-v4-flash",
            content: "",
            reasoningContent: "Cross-checked both pages; ready to synthesize.",
            finishReason: "tool_calls",
            toolCalls: [
              {
                id: "call_submit",
                type: "function",
                function: {
                  name: "submit_research_report",
                  arguments: JSON.stringify({
                    executiveSummary:
                      "Kereta Cepat Whoosh adalah kereta cepat pertama di Asia Tenggara yang menghubungkan Jakarta dan Bandung dengan kecepatan operasional hingga 350 km/jam.",
                    verifiedFacts: [
                      {
                        claim: "Kecepatan operasional Whoosh mencapai 350 km/jam di jalur 142,3 km.",
                        confidence: "high",
                        supportingUrls: [searchUrl1, searchUrl2, hallucinatedUrl],
                        verificationNote: "Dikonfirmasi oleh Wikipedia dan Antara News.",
                      },
                    ],
                    conflictingOrUncertainPoints: [
                      "Proyeksi perpanjangan rute ke Surabaya masih dalam tahap kajian.",
                    ],
                    sources: [
                      {
                        title: "Kereta Cepat Whoosh - Wikipedia",
                        sourceUrl: searchUrl1,
                        publisher: "id.wikipedia.org",
                        publishedDate: "2026-12-01",
                        summary: "Ringkasan teknis jalur 142,3 km dan kecepatan 350 km/jam.",
                        keyFacts: ["Panjang lintasan 142,3 km", "Kecepatan 350 km/jam"],
                      },
                      {
                        title: "Invented Fake Source",
                        sourceUrl: hallucinatedUrl,
                        publisher: "fake-invented-source.example",
                        summary: "Must be stripped by grounding guard.",
                        keyFacts: ["Fake fact"],
                      },
                    ],
                  }),
                },
              },
            ],
            usage: makeUsage(410),
            durationMs: 140,
          };
        }
      ),
    };

    const result = await runAutonomousDeepSeekResearch(
      {
        topic: "Perkembangan Kereta Cepat Whoosh",
        ideaPrompt: "Jelaskan sejarah dan teknologi Kereta Cepat Whoosh Jakarta-Bandung.",
        contentType: "informational",
        language: "id",
      },
      {
        adapter: mockAdapter,
        searchFn: async ({ query }) => ({
          query,
          results: [
            {
              title: "Kereta Cepat Whoosh - Wikipedia",
              url: searchUrl1,
              snippet: "Kereta cepat pertama di Asia Tenggara.",
              engine: "wikipedia_id",
              domain: "id.wikipedia.org",
            },
            {
              title: "Whoosh Catat Rekor Penumpang",
              url: searchUrl2,
              snippet: "Operasional 350 km/jam Jakarta-Bandung.",
              engine: "bing_news_rss",
              domain: "antaranews.com",
            },
          ],
          enginesAttempted: ["wikipedia_id", "bing_news_rss"],
          enginesSucceeded: ["wikipedia_id", "bing_news_rss"],
          usedSearxng: false,
          warnings: [],
          durationMs: 45,
        }),
        readUrlFn: async (url) => ({
          ok: true,
          url,
          finalUrl: url,
          title: url.includes("wikipedia")
            ? "Kereta Cepat Whoosh - Wikipedia"
            : "Whoosh Catat Rekor Penumpang",
          domain: url.includes("wikipedia") ? "id.wikipedia.org" : "antaranews.com",
          contentType: "text/html",
          publishedDate: "2026-12-01",
          excerpt: "Jalur sepanjang 142,3 km dengan kecepatan maksimal 350 km/jam.",
          text: "Kereta Cepat Whoosh beroperasi di lintas Jakarta-Bandung sepanjang 142,3 km dengan kecepatan maksimal 350 km/jam dan dioperasikan oleh PT KCIC.",
          wordCount: 24,
          fetchedAt: new Date().toISOString(),
          error: null,
        }),
      }
    );

    expect(result.researchPerformed).toBe(true);
    expect(result.queriesExecuted.length).toBe(2); // initial search + expansion search
    expect(result.pagesRead.filter((p) => p.ok).length).toBe(2);
    expect(result.steps.map((s) => s.phase)).toEqual(
      expect.arrayContaining(["decide", "search", "read", "expand", "synthesize"])
    );
    // Hallucinated URL MUST be stripped from both sources and supportingUrls!
    expect(result.sources.some((s) => s.sourceUrl === hallucinatedUrl)).toBe(false);
    expect(result.sources.some((s) => s.sourceUrl === searchUrl1 && s.openedAndRead)).toBe(true);
    expect(result.sources.some((s) => s.sourceUrl === searchUrl2 && s.openedAndRead)).toBe(true);
    expect(result.verifiedFacts[0]!.supportingUrls).toEqual([searchUrl1, searchUrl2]);
    expect(result.verifiedFacts[0]!.confidence).toBe("high");
    expect(result.researchRecord.mainFindings.length).toBeGreaterThan(0);

    // Verify Creative Story Writer receives the autonomous research synthesis cleanly
    const mockProject: ProjectSummaryRecord = {
      id: "11111111-1111-4111-8111-111111111111",
      seriesId: null,
      seriesTitle: null,
      episodeId: null,
      episodeNumber: 1,
      episodeTitle: "Whoosh",
      title: "Perkembangan Kereta Cepat Whoosh",
      ideaPrompt: "Jelaskan sejarah dan teknologi Kereta Cepat Whoosh.",
      contentType: "informational",
      genres: ["Technology", "History"],
      platform: "youtube",
      presenterSlug: "vara",
      presenterSlugs: ["vara"],
      mainCastSlugs: ["vara"],
      dialogueLanguage: "id",
      aspectRatio: "16:9",
      targetResolution: "1080p",
      targetDurationSeconds: 24,
      endingType: "complete",
      researchRecord: result.researchRecord,
      stage: "create",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const storyMsgs = buildCreativeStoryMessages({
      project: mockProject,
      autonomousResearch: result,
      verifiedSources: result.sources,
    });
    const userMsg = storyMsgs[1]!.content;
    expect(userMsg).toContain("Autonomous Live Internet Research Synthesis");
    expect(userMsg).toContain("350 km/jam");
    expect(userMsg).toContain(searchUrl1);
  });

  it("enforces owner-only 401 auth on POST /api/research/autonomous", async () => {
    vi.resetModules();
    vi.doMock("@/lib/supabase/owner-auth", () => ({
      requireVerifiedOwnerApi: vi.fn(async () => ({
        ok: false,
        response: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
      })),
    }));
    const { POST } = await import("@/app/api/research/autonomous/route");
    const req = new Request("http://localhost:3000/api/research/autonomous", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: "Sejarah Kereta Cepat Whoosh" }),
    });
    const res = await POST(req as never);
    expect(res.status).toBe(401);
  }, 15_000);

  it("safely discards truncated synthesis JSON when DeepSeek returns finishReason=length and falls back to grounded read pages", async () => {
    const searchUrl = "https://id.wikipedia.org/wiki/Kereta_Cepat_Whoosh";
    let callCount = 0;

    const mockAdapter = {
      createChatCompletion: vi.fn(async (): Promise<DeepSeekCompletionResult> => {
        callCount += 1;
        if (callCount === 1) {
          return {
            id: "r1",
            model: "deepseek-v4-flash",
            content: "",
            reasoningContent: "Searching topic.",
            finishReason: "tool_calls",
            toolCalls: [
              {
                id: "call_search",
                type: "function",
                function: {
                  name: "web_search",
                  arguments: JSON.stringify({ query: "Kereta Cepat Whoosh", language: "id" }),
                },
              },
            ],
            usage: makeUsage(200),
            durationMs: 100,
          };
        }
        if (callCount === 2) {
          return {
            id: "r2",
            model: "deepseek-v4-flash",
            content: "",
            reasoningContent: "Reading source.",
            finishReason: "tool_calls",
            toolCalls: [
              {
                id: "call_read",
                type: "function",
                function: {
                  name: "read_webpage",
                  arguments: JSON.stringify({ url: searchUrl }),
                },
              },
            ],
            usage: makeUsage(220),
            durationMs: 100,
          };
        }
        // Forced final synthesis turn stops with finishReason="length" & partial JSON!
        return {
          id: "r3_trunc",
          model: "deepseek-v4-flash",
          content: '{"executiveSummary":"PARTIAL_TRUNCATED_MUST_NOT_BE_SAVED","verifiedFacts":[',
          reasoningContent: "Ran out of tokens during synthesis.",
          finishReason: "length",
          toolCalls: [],
          usage: makeUsage(4096),
          durationMs: 180,
        };
      }),
    };

    const result = await runAutonomousDeepSeekResearch(
      {
        topic: "Kereta Cepat Whoosh",
        contentType: "informational",
        language: "id",
        maxIterations: 2,
      },
      {
        adapter: mockAdapter,
        searchFn: async ({ query }) => ({
          query,
          results: [
            {
              title: "Kereta Cepat Whoosh - Wikipedia",
              url: searchUrl,
              snippet: "Kereta cepat pertama di Asia Tenggara.",
              engine: "wikipedia_id",
              domain: "id.wikipedia.org",
            },
          ],
          enginesAttempted: ["wikipedia_id"],
          enginesSucceeded: ["wikipedia_id"],
          usedSearxng: false,
          warnings: [],
          durationMs: 25,
        }),
        readUrlFn: async (url) => ({
          ok: true,
          url,
          finalUrl: url,
          title: "Kereta Cepat Whoosh - Wikipedia",
          domain: "id.wikipedia.org",
          contentType: "text/html",
          publishedDate: "2026-12-01",
          excerpt: "Jalur sepanjang 142,3 km dengan kecepatan maksimal 350 km/jam.",
          text: "Kereta Cepat Whoosh beroperasi di lintas Jakarta-Bandung sepanjang 142,3 km dengan kecepatan maksimal 350 km/jam.",
          wordCount: 18,
          fetchedAt: new Date().toISOString(),
          error: null,
        }),
      }
    );

    // Partial truncated JSON MUST NOT leak into executiveSummary!
    expect(result.executiveSummary).not.toContain("PARTIAL_TRUNCATED_MUST_NOT_BE_SAVED");
    expect(result.steps.some((s) => /finish_reason=length/i.test(s.summary))).toBe(true);
    // Grounded read source is still preserved cleanly
    expect(result.sources.some((s) => s.sourceUrl === searchUrl && s.openedAndRead)).toBe(true);
  });

  it.runIf(process.env.SHAA_RUN_LIVE_RESEARCH_TEST === "1")(
    "LIVE NO-URL END-TO-END: DeepSeek autonomously searches, opens & reads real web pages, verifies facts, and cites real URLs",
    async () => {
      // Load DEEPSEEK_API_KEY / DEEPSEEK_MODEL from .env.local without printing any secrets
      const envPath = path.join(process.cwd(), ".env.local");
      if (fs.existsSync(envPath)) {
        const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
        for (const line of lines) {
          const m = line.match(/^(DEEPSEEK_API_KEY|DEEPSEEK_MODEL|SEARXNG_BASE_URL)=(.*)$/);
          if (m && m[1] && !process.env[m[1]]) {
            process.env[m[1]] = m[2]!.trim().replace(/^["']|["']$/g, "");
          }
        }
      }

      const result = await runAutonomousDeepSeekResearch({
        topic: "Perkembangan dan Teknologi Kereta Cepat Whoosh Jakarta-Bandung",
        ideaPrompt:
          "Buatkan riset faktual mendalam mengenai sejarah pembangunan, teknologi kecepatan, operator, dan perkembangan terbaru Kereta Cepat Whoosh Jakarta-Bandung untuk bahan video anime informasional SHAA Productions.",
        contentType: "informational",
        language: "id",
        maxIterations: 4,
        maxSearches: 3,
        maxPagesRead: 4,
        maxWallClockMs: 50_000,
      });

      console.log(
        "LIVE_AUTONOMOUS_RESEARCH_PROOF=" +
          JSON.stringify(
            {
              researchPerformed: result.researchPerformed,
              usedSearxng: result.usedSearxng,
              searchBackendUsed: result.searchBackendUsed,
              queriesExecuted: result.queriesExecuted,
              pagesRead: result.pagesRead,
              steps: result.steps.map((s) => ({
                stepIndex: s.stepIndex,
                phase: s.phase,
                toolName: s.toolName,
                query: s.query,
                url: s.url,
                resultsCount: s.resultsCount,
                summary: s.summary,
              })),
              executiveSummary: result.executiveSummary,
              verifiedFacts: result.verifiedFacts,
              conflictingOrUncertainPoints: result.conflictingOrUncertainPoints,
              sources: result.sources.map((s) => ({
                title: s.title,
                sourceUrl: s.sourceUrl,
                publisher: s.publisher,
                openedAndRead: s.openedAndRead,
                verified: s.verified,
                engines: s.engines,
              })),
              iterationsUsed: result.iterationsUsed,
              totalDurationMs: result.totalDurationMs,
              llmUsage: result.llmUsage,
            },
            null,
            2
          )
      );

      expect(result.researchPerformed).toBe(true);
      expect(result.queriesExecuted.length).toBeGreaterThanOrEqual(1);
      expect(result.pagesRead.some((p) => p.ok && p.wordCount >= 30)).toBe(true);
      expect(result.sources.length).toBeGreaterThanOrEqual(2);
      expect(result.verifiedFacts.length).toBeGreaterThanOrEqual(2);
      expect(result.executiveSummary.length).toBeGreaterThan(40);
    },
    75_000
  );
});
