import type { InformationalResearchRecord } from "@/lib/creative/types";
import { AI_SOCKET_TIMEOUT_MS } from "@/lib/providers/timeout-policy";
import {
  createSumopodAdapter,
  extractJsonString,
  type DeepSeekChatMessage,
  type DeepSeekToolDefinition,
  type SumopodDeepSeekAdapter,
} from "@/lib/providers/sumopod-deepseek";
import {
  executeAutonomousWebSearch,
  extractDomainFromUrl,
  normalizeSearchUrl,
} from "./search-provider";
import {
  autonomousResearchSynthesisSchema,
  type AutonomousResearchInput,
  type AutonomousResearchOutput,
  type AutonomousResearchSource,
  type AutonomousResearchStep,
  type ReadWebpageResult,
  type ResearchSearchEngineId,
  type SearchResultItem,
  type VerifiedResearchFact,
  type WebSearchResponse,
} from "./types";
import { readAutonomousWebpage } from "./url-reader";

export interface AutonomousResearchDeps {
  adapter?: Pick<SumopodDeepSeekAdapter, "createChatCompletion">;
  searchFn?: (params: {
    query: string;
    language?: "id" | "en";
    focus?: "general" | "news" | "academic";
    limit?: number;
  }) => Promise<WebSearchResponse>;
  readUrlFn?: (url: string) => Promise<ReadWebpageResult>;
  now?: () => number;
}

const AUTONOMOUS_RESEARCH_TOOLS: DeepSeekToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the public web (SearXNG / Wikipedia / Bing News / OpenAlex / DuckDuckGo) to discover authoritative sources and recent developments for a topic. Formulate focused keywords yourself — never ask the user for URLs.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Concise search query keywords (3 to 12 words).",
          },
          language: {
            type: "string",
            enum: ["id", "en"],
            description: "Preferred language for search results ('id' or 'en').",
          },
          focus: {
            type: "string",
            enum: ["general", "news", "academic"],
            description:
              "Use 'general' for broad encyclopedic + news coverage, 'news' for latest developments/dates, or 'academic' for scientific papers.",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_webpage",
      description:
        "Open and read the full readable content of a public webpage URL returned by web_search so you can inspect detailed facts, dates, numbers, and compare claims across independent sources.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Exact http(s) URL returned by web_search.",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "submit_research_report",
      description:
        "Submit the final verified, evidence-based research synthesis AFTER searching, opening & reading at least 2 relevant webpages, cross-checking facts across sources, and expanding search if needed.",
      parameters: {
        type: "object",
        properties: {
          executiveSummary: {
            type: "string",
            description:
              "Concise, evidence-grounded summary synthesizing verified findings for anime storytelling.",
          },
          verifiedFacts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                claim: { type: "string" },
                confidence: { type: "string", enum: ["high", "medium", "low"] },
                supportingUrls: {
                  type: "array",
                  items: { type: "string" },
                },
                verificationNote: { type: "string" },
              },
              required: ["claim", "confidence", "supportingUrls"],
            },
          },
          conflictingOrUncertainPoints: {
            type: "array",
            items: { type: "string" },
          },
          sources: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                sourceUrl: { type: "string" },
                publisher: { type: "string" },
                publishedDate: { type: "string" },
                summary: { type: "string" },
                keyFacts: {
                  type: "array",
                  items: { type: "string" },
                },
              },
              required: ["title", "sourceUrl", "summary", "keyFacts"],
            },
          },
        },
        required: [
          "executiveSummary",
          "verifiedFacts",
          "conflictingOrUncertainPoints",
          "sources",
        ],
      },
    },
  },
];

function safeParseToolArgs(rawArgs: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawArgs);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    try {
      const extracted = JSON.parse(extractJsonString(rawArgs));
      return extracted && typeof extracted === "object" && !Array.isArray(extracted)
        ? (extracted as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
}

function buildAutonomousSystemPrompt(params: {
  language: "id" | "en";
  maxSearches: number;
  maxPagesRead: number;
}): string {
  const outputLang =
    params.language === "id"
      ? "Bahasa Indonesia (clear, accurate, journalistic Indonesian)"
      : "English (clear, accurate, journalistic English)";

  return [
    "You are the Autonomous Internet Research Agent for SHAA Productions (Private AI Anime Production Studio).",
    "The user provides ONLY a topic or creative idea — NEVER ask the user for URLs, articles, or search commands.",
    "",
    "Follow this strict 6-stage research workflow:",
    "1. SEARCH: Formulate focused search queries yourself and call `web_search` to discover authoritative sources (use Indonesian and/or English queries as best fits the topic).",
    "2. READ: Call `read_webpage` on at least 2 distinct promising URLs returned by `web_search` to inspect actual page content — do NOT rely on snippets alone.",
    "3. ANALYZE: Extract concrete dates, numbers, names, mechanisms, and key context from the pages you read.",
    "4. VERIFY: Compare claims across independent sources. Distinguish consensus verified facts (`high`), single-source claims (`medium`), and uncertain/conflicting points (`low`).",
    "5. EXPAND: If initial results lack recent facts, context, or independent corroboration, run a targeted follow-up `web_search` (and read another page) within your tool budget.",
    "6. SYNTHESIZE: Call `submit_research_report` with evidence-backed conclusions ready for SHAA Productions' AI Story Writer & AI Anime Director.",
    "",
    "STRICT INTEGRITY RULES:",
    "- NEVER fabricate URLs, statistics, dates, quotes, or citations. Every `sourceUrl` and `supportingUrls` entry MUST be an exact URL returned by `web_search` or `read_webpage` in this session.",
    "- If a webpage fails to load or is gated by anti-bot/CAPTCHA, skip it honestly and read another real source.",
    `- Budget ceiling: max ${params.maxSearches} web_search calls and max ${params.maxPagesRead} read_webpage calls. Be efficient — you may batch parallel tool calls.`,
    `- Write executiveSummary, verifiedFacts, conflictingOrUncertainPoints, and source summaries in ${outputLang}.`,
  ].join("\n");
}

function buildEmptyResearchRecord(topic: string, note: string): InformationalResearchRecord {
  return {
    researchTopic: topic.slice(0, 240),
    mainFindings: [],
    importantClaims: [],
    uncertaintyNotes: note.slice(0, 1000),
  };
}

function buildResearchRecordFromSynthesis(params: {
  topic: string;
  executiveSummary: string;
  verifiedFacts: VerifiedResearchFact[];
  conflictingOrUncertainPoints: string[];
  sources: AutonomousResearchSource[];
}): InformationalResearchRecord {
  const titleByUrl = new Map<string, string>();
  for (const s of params.sources) {
    titleByUrl.set(s.sourceUrl.toLowerCase(), s.title);
  }

  const mainFindings: string[] = [];
  if (params.executiveSummary.trim().length >= 2) {
    mainFindings.push(params.executiveSummary.trim().slice(0, 400));
  }
  for (const fact of params.verifiedFacts) {
    if (mainFindings.length >= 10) break;
    if (fact.claim.trim().length >= 2) {
      mainFindings.push(fact.claim.trim().slice(0, 400));
    }
  }

  const importantClaims = params.verifiedFacts.slice(0, 15).map((fact) => {
    const firstUrl = fact.supportingUrls[0]?.toLowerCase() ?? "";
    const matchedTitle = firstUrl ? titleByUrl.get(firstUrl) ?? "" : "";
    return {
      claim: fact.claim.trim().slice(0, 400),
      sourceTitle: matchedTitle.slice(0, 200),
      verificationStatus:
        fact.confidence === "high"
          ? ("verified" as const)
          : fact.confidence === "medium"
            ? ("interpretation" as const)
            : ("uncertain" as const),
    };
  });

  const uncertaintyNotes = params.conflictingOrUncertainPoints
    .filter((p) => p.trim().length > 0)
    .join(" | ")
    .slice(0, 1000);

  return {
    researchTopic: params.topic.trim().slice(0, 240),
    mainFindings,
    importantClaims,
    uncertaintyNotes,
  };
}

function buildFallbackSynthesisFromEvidence(params: {
  topic: string;
  language: "id" | "en";
  discoveredByUrl: Map<string, SearchResultItem>;
  readPagesByUrl: Map<string, ReadWebpageResult>;
}): {
  executiveSummary: string;
  verifiedFacts: VerifiedResearchFact[];
  conflictingOrUncertainPoints: string[];
  sources: AutonomousResearchSource[];
} {
  const accessedDate = new Date().toISOString().slice(0, 10);
  const sources: AutonomousResearchSource[] = [];
  const facts: VerifiedResearchFact[] = [];

  for (const page of params.readPagesByUrl.values()) {
    if (!page.ok) continue;
    const discovered = params.discoveredByUrl.get(page.url.toLowerCase());
    const firstSentences = page.text
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 30)
      .slice(0, 3);
    sources.push({
      title: page.title || discovered?.title || page.domain,
      sourceUrl: page.finalUrl || page.url,
      publisher: page.domain,
      publishedDate: page.publishedDate ?? discovered?.publishedDate ?? "",
      accessedDate,
      summary: (page.excerpt || firstSentences[0] || page.title).slice(0, 650),
      keyFacts: firstSentences.map((s) => s.slice(0, 280)),
      verified: true,
      openedAndRead: true,
      engines: discovered ? [discovered.engine] : ["web_reader"],
    });
    if (firstSentences[0]) {
      facts.push({
        claim: firstSentences[0].slice(0, 400),
        confidence: "medium",
        supportingUrls: [page.finalUrl || page.url],
        verificationNote: `Extracted directly from opened webpage (${page.domain}).`,
      });
    }
  }

  if (sources.length < 3) {
    for (const item of params.discoveredByUrl.values()) {
      if (sources.some((s) => s.sourceUrl.toLowerCase() === item.url.toLowerCase())) {
        continue;
      }
      sources.push({
        title: item.title,
        sourceUrl: item.url,
        publisher: item.domain,
        publishedDate: item.publishedDate ?? "",
        accessedDate,
        summary: item.snippet || item.title,
        keyFacts: item.snippet ? [item.snippet.slice(0, 280)] : [],
        verified: false,
        openedAndRead: false,
        engines: [item.engine],
      });
      if (sources.length >= 5) break;
    }
  }

  const executiveSummary =
    sources.length > 0
      ? params.language === "id"
        ? `Riset otonom untuk "${params.topic}" mengumpulkan ${sources.length} sumber web nyata (${params.readPagesByUrl.size} halaman dibaca langsung). Ringkasan utama: ${sources[0]!.summary}`
        : `Autonomous research for "${params.topic}" gathered ${sources.length} real web sources (${params.readPagesByUrl.size} webpages opened and read). Lead summary: ${sources[0]!.summary}`
      : params.language === "id"
        ? `Riset otonom untuk "${params.topic}" tidak menemukan sumber web yang dapat dibaca pada percobaan ini.`
        : `Autonomous research for "${params.topic}" did not find readable public web sources on this run.`;

  return {
    executiveSummary: executiveSummary.slice(0, 2400),
    verifiedFacts: facts.slice(0, 12),
    conflictingOrUncertainPoints:
      params.readPagesByUrl.size < 2
        ? [
            params.language === "id"
              ? "Jumlah sumber halaman penuh yang berhasil dibaca terbatas; verifikasi tambahan disarankan jika membutuhkan data sangat spesifik."
              : "Limited full webpages were readable in this run; additional verification is recommended for highly specific claims.",
          ]
        : [],
    sources,
  };
}

/**
 * Runs genuine Autonomous DeepSeek Internet Research:
 * - Entertainment: skips mandatory internet search unless `forceResearch: true`.
 * - Informational (or forced): runs a bounded DeepSeek tool-calling loop
 *   (Search → Read → Analyze → Verify → Expand → Synthesize) with ZERO user URLs required.
 * - Strictly grounds all output URLs against actual URLs returned by `web_search` / `read_webpage`.
 */
export async function runAutonomousDeepSeekResearch(
  input: AutonomousResearchInput,
  deps: AutonomousResearchDeps = {}
): Promise<AutonomousResearchOutput> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const topic = input.topic.trim();
  const language: "id" | "en" = input.language === "en" ? "en" : "id";
  const contentType = input.contentType;

  // Stage 1: Decision — Entertainment stays free for pure creativity unless owner opts in
  const shouldResearch =
    input.forceResearch === true ||
    (contentType === "informational" && input.forceResearch !== false);

  if (!shouldResearch) {
    const decisionReason =
      language === "id"
        ? "Konten Entertainment menggunakan kreativitas murni tanpa riset internet wajib."
        : "Entertainment content uses pure creative imagination without mandatory internet search.";
    return {
      researchPerformed: false,
      decisionReason,
      topic,
      language,
      contentType,
      searchBackendUsed: [],
      usedSearxng: false,
      queriesExecuted: [],
      pagesRead: [],
      steps: [
        {
          stepIndex: 1,
          phase: "decide",
          toolName: "decision",
          summary: decisionReason,
          durationMs: Math.max(0, now() - startedAt),
        },
      ],
      executiveSummary: "",
      verifiedFacts: [],
      conflictingOrUncertainPoints: [],
      sources: [],
      researchRecord: buildEmptyResearchRecord(topic, decisionReason),
      iterationsUsed: 0,
      totalDurationMs: Math.max(0, now() - startedAt),
      llmUsage: {
        promptTokens: 0,
        cachedPromptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      },
    };
  }

  const maxIterations = Math.max(2, Math.min(6, input.maxIterations ?? 4));
  const maxSearches = Math.max(1, Math.min(5, input.maxSearches ?? 3));
  const maxPagesRead = Math.max(1, Math.min(5, input.maxPagesRead ?? 3));
  const maxWallClockMs = Math.max(
    10_000,
    Math.min(
      AI_SOCKET_TIMEOUT_MS.deepseekResearchWallClockMax,
      input.maxWallClockMs ?? AI_SOCKET_TIMEOUT_MS.deepseekResearchWallClock
    )
  );

  const adapter = deps.adapter ?? createSumopodAdapter();
  const searchFn = deps.searchFn ?? ((p) => executeAutonomousWebSearch(p));
  const readUrlFn = deps.readUrlFn ?? ((u) => readAutonomousWebpage(u));

  const steps: AutonomousResearchStep[] = [];
  const enginesUsedSet = new Set<ResearchSearchEngineId>();
  let usedSearxng = false;
  const queriesExecuted: string[] = [];
  const discoveredByUrl = new Map<string, SearchResultItem>();
  const readPagesByUrl = new Map<string, ReadWebpageResult>();
  const pagesReadLog: AutonomousResearchOutput["pagesRead"] = [];

  const llmUsage = {
    promptTokens: 0,
    cachedPromptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };

  const addUsage = (usage: {
    promptTokens: number;
    cachedPromptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }) => {
    llmUsage.promptTokens += usage.promptTokens;
    llmUsage.cachedPromptTokens += usage.cachedPromptTokens;
    llmUsage.completionTokens += usage.completionTokens;
    llmUsage.totalTokens += usage.totalTokens;
    llmUsage.estimatedCostUsd =
      Math.round((llmUsage.estimatedCostUsd + usage.estimatedCostUsd) * 1_000_000) /
      1_000_000;
  };

  const decisionReason =
    input.forceResearch === true && contentType === "entertainment"
      ? "Owner enabled optional autonomous web research for Entertainment topic."
      : "Informational content requires autonomous internet research, multi-source verification, and real citations.";

  steps.push({
    stepIndex: 1,
    phase: "decide",
    toolName: "decision",
    summary: decisionReason,
    durationMs: Math.max(0, now() - startedAt),
  });

  const selectionContext = input.informationalSelection
    ? [
        `Primary Category (Research Focus): ${input.informationalSelection.primaryCategory}`,
        input.informationalSelection.supportingCategories.length > 0
          ? `Supporting Categories: ${input.informationalSelection.supportingCategories.join(", ")}`
          : "",
        `Presentation Style: ${input.informationalSelection.primaryPresentationStyle}${
          input.informationalSelection.supportingPresentationStyle
            ? ` + ${input.informationalSelection.supportingPresentationStyle}`
            : ""
        }`,
      ]
        .filter(Boolean)
        .join(" | ")
    : "";

  const userTaskPrompt = [
    `Topic / Title: ${topic}`,
    input.ideaPrompt?.trim() ? `User Idea / Brief: ${input.ideaPrompt.trim()}` : "",
    selectionContext ? `Informational Direction: ${selectionContext}` : "",
    `Target Output Language: ${language === "id" ? "Bahasa Indonesia" : "English"}`,
    "",
    "No URLs were provided by the user. Autonomously formulate your own search queries, search the web, open and read at least 2 relevant webpages, cross-verify facts across sources, run an expansion query if needed, and call `submit_research_report` with your evidence-grounded synthesis.",
  ]
    .filter(Boolean)
    .join("\n");

  const messages: DeepSeekChatMessage[] = [
    {
      role: "system",
      content: buildAutonomousSystemPrompt({ language, maxSearches, maxPagesRead }),
    },
    { role: "user", content: userTaskPrompt },
  ];

  let searchCount = 0;
  let readCount = 0;
  let iterationsUsed = 0;
  let finalSynthesis: {
    executiveSummary: string;
    verifiedFacts: VerifiedResearchFact[];
    conflictingOrUncertainPoints: string[];
    sources: Array<{
      title: string;
      sourceUrl: string;
      publisher?: string;
      publishedDate?: string;
      summary: string;
      keyFacts: string[];
    }>;
  } | null = null;
  let lastAssistantContent = "";
  let nudgedToReadOnce = false;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    if (now() - startedAt >= maxWallClockMs) {
      break;
    }

    iterationsUsed += 1;
    const budgetExhaustedForDiscovery =
      (searchCount >= maxSearches && readCount >= 2) ||
      (searchCount >= 2 && readCount >= maxPagesRead);
    // Reserve final step for a crisp, compact JSON synthesis call once we have searched, expanded, and read real pages
    if (
      (iter === maxIterations - 1 || budgetExhaustedForDiscovery) &&
      searchCount > 0 &&
      readCount > 0
    ) {
      break;
    }
    const turnTimeoutMs = Math.max(
      20_000,
      Math.min(
        AI_SOCKET_TIMEOUT_MS.deepseekResearchTurn,
        maxWallClockMs - (now() - startedAt) + 5_000
      )
    );

    const turn = await adapter.createChatCompletion({
      messages,
      temperature: 0.25,
      maxTokens: 4096,
      tools: AUTONOMOUS_RESEARCH_TOOLS,
      toolChoice: "auto",
      timeoutMs: turnTimeoutMs,
      retry: { maxAttempts: 2 },
    });

    addUsage(turn.usage);
    if (turn.content.trim()) {
      lastAssistantContent = turn.content.trim();
    }

    messages.push({
      role: "assistant",
      content: turn.content || null,
      ...(turn.toolCalls.length > 0 ? { tool_calls: turn.toolCalls } : {}),
      ...(turn.reasoningContent ? { reasoning_content: turn.reasoningContent } : {}),
    });

    if (turn.toolCalls.length === 0) {
      // Model responded without calling a tool — reject truncated outputs (`finishReason === "length"`)
      if (turn.finishReason !== "length" && turn.content.trim()) {
        try {
          const parsedCandidate = JSON.parse(extractJsonString(turn.content));
          const checked = autonomousResearchSynthesisSchema.safeParse(parsedCandidate);
          if (checked.success && searchCount > 0) {
            finalSynthesis = checked.data;
            steps.push({
              stepIndex: steps.length + 1,
              phase: "synthesize",
              toolName: "submit_research_report",
              summary: `Synthesized ${checked.data.verifiedFacts.length} verified facts across ${checked.data.sources.length} sources.`,
              durationMs: turn.durationMs,
            });
            break;
          }
        } catch {
          // Not valid JSON; continue or break cleanly
        }
      }
      if (searchCount === 0 && iter < maxIterations - 1) {
        messages.push({
          role: "user",
          content:
            "You have not searched the internet yet. Call `web_search` now with focused keywords to gather real sources before answering.",
        });
        continue;
      }
      break;
    }

    // Execute every tool call in this turn cleanly
    for (const tc of turn.toolCalls) {
      const fnName = tc.function.name;
      const args = safeParseToolArgs(tc.function.arguments);

      if (fnName === "web_search") {
        const rawQuery = typeof args.query === "string" ? args.query.trim() : "";
        if (!rawQuery) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({ error: "Missing required parameter: query" }),
          });
          continue;
        }
        if (searchCount >= maxSearches) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              error: `Search budget reached (${maxSearches}/${maxSearches}). Open relevant URLs or call submit_research_report now.`,
            }),
          });
          continue;
        }

        const qLang: "id" | "en" =
          args.language === "en" ? "en" : args.language === "id" ? "id" : language;
        const focus: "general" | "news" | "academic" =
          args.focus === "news" || args.focus === "academic" ? args.focus : "general";

        searchCount += 1;
        queriesExecuted.push(rawQuery);
        const searchStart = now();
        const searchRes = await searchFn({
          query: rawQuery,
          language: qLang,
          focus,
          limit: 8,
        });

        for (const eng of searchRes.enginesSucceeded) {
          enginesUsedSet.add(eng);
        }
        if (searchRes.usedSearxng) usedSearxng = true;

        for (const item of searchRes.results) {
          const norm = normalizeSearchUrl(item.url) ?? item.url;
          discoveredByUrl.set(norm.toLowerCase(), { ...item, url: norm });
        }

        steps.push({
          stepIndex: steps.length + 1,
          phase: searchCount === 1 ? "search" : "expand",
          toolName: "web_search",
          query: rawQuery,
          resultsCount: searchRes.results.length,
          summary: `Query "${rawQuery}" returned ${searchRes.results.length} results via [${searchRes.enginesSucceeded.join(", ") || "none"}].`,
          durationMs: Math.max(0, now() - searchStart),
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            query: rawQuery,
            usedSearxng: searchRes.usedSearxng,
            enginesSucceeded: searchRes.enginesSucceeded,
            resultsCount: searchRes.results.length,
            results: searchRes.results.map((r) => ({
              title: r.title,
              url: r.url,
              domain: r.domain,
              snippet: r.snippet,
              engine: r.engine,
              publishedDate: r.publishedDate ?? null,
            })),
          }),
        });
        continue;
      }

      if (fnName === "read_webpage") {
        const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
        const normUrl = rawUrl ? normalizeSearchUrl(rawUrl) : null;
        if (!normUrl) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({ ok: false, error: "Invalid http(s) URL." }),
          });
          continue;
        }

        const cached = readPagesByUrl.get(normUrl.toLowerCase());
        if (cached) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              ok: cached.ok,
              url: cached.url,
              finalUrl: cached.finalUrl,
              title: cached.title,
              domain: cached.domain,
              wordCount: cached.wordCount,
              note: "Already read earlier in this session.",
              text: cached.text.slice(0, 2400),
            }),
          });
          continue;
        }

        if (readCount >= maxPagesRead) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              ok: false,
              error: `Webpage read budget reached (${maxPagesRead}/${maxPagesRead}). Call submit_research_report with your verified findings now.`,
            }),
          });
          continue;
        }

        readCount += 1;
        const readStart = now();
        const page = await readUrlFn(normUrl);
        readPagesByUrl.set(normUrl.toLowerCase(), page);
        if (page.finalUrl) {
          const normFinal = normalizeSearchUrl(page.finalUrl) ?? page.finalUrl;
          readPagesByUrl.set(normFinal.toLowerCase(), page);
        }

        pagesReadLog.push({
          url: page.finalUrl || normUrl,
          title: page.title || extractDomainFromUrl(normUrl),
          domain: page.domain || extractDomainFromUrl(normUrl),
          wordCount: page.wordCount,
          ok: page.ok,
          error: page.error ?? null,
        });

        steps.push({
          stepIndex: steps.length + 1,
          phase: "read",
          toolName: "read_webpage",
          url: page.finalUrl || normUrl,
          summary: page.ok
            ? `Read "${page.title || page.domain}" (${page.wordCount} words).`
            : `Skipped ${extractDomainFromUrl(normUrl)}: ${page.error ?? "unreadable"}.`,
          durationMs: Math.max(0, now() - readStart),
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: page.ok,
            url: page.url,
            finalUrl: page.finalUrl,
            title: page.title,
            domain: page.domain,
            publishedDate: page.publishedDate ?? null,
            wordCount: page.wordCount,
            text: page.ok ? page.text.slice(0, 2200) : "",
            error: page.error ?? null,
          }),
        });
        continue;
      }

      if (fnName === "submit_research_report") {
        // Enforce genuine search + read before accepting final report if budget remains
        if (searchCount === 0 && iter < maxIterations - 1) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              accepted: false,
              error:
                "You must call web_search first to discover real sources before submitting the research report.",
            }),
          });
          continue;
        }
        if (
          readCount === 0 &&
          discoveredByUrl.size > 0 &&
          !nudgedToReadOnce &&
          iter < maxIterations - 1 &&
          now() - startedAt < maxWallClockMs - 8_000
        ) {
          nudgedToReadOnce = true;
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              accepted: false,
              error:
                "Please call read_webpage on at least 1–2 relevant URLs from your search results to verify details before submitting the final report.",
            }),
          });
          continue;
        }

        const checked = autonomousResearchSynthesisSchema.safeParse(args);
        if (!checked.success) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({
              accepted: false,
              error: `Invalid report schema: ${checked.error.issues
                .map((i) => `${i.path.join(".")}: ${i.message}`)
                .join("; ")}`,
            }),
          });
          continue;
        }

        finalSynthesis = checked.data;
        steps.push({
          stepIndex: steps.length + 1,
          phase: "synthesize",
          toolName: "submit_research_report",
          summary: `Synthesized ${checked.data.verifiedFacts.length} verified facts and ${checked.data.sources.length} cited sources.`,
          durationMs: turn.durationMs,
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ accepted: true }),
        });
        break;
      }

      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify({ error: `Unknown tool: ${fnName}` }),
      });
    }

    if (finalSynthesis) break;
  }

  // Compact evidence-grounded JSON synthesis turn when tools gathered real web pages/results
  // but submit_research_report wasn't already invoked directly inside the loop.
  if (!finalSynthesis && (discoveredByUrl.size > 0 || readPagesByUrl.size > 0)) {
    if (lastAssistantContent) {
      try {
        const maybe = autonomousResearchSynthesisSchema.safeParse(
          JSON.parse(extractJsonString(lastAssistantContent))
        );
        if (maybe.success) finalSynthesis = maybe.data;
      } catch {
        // ignore
      }
    }

    if (!finalSynthesis) {
      try {
        const seenDigestUrls = new Set<string>();
        const uniqueReadPages: ReadWebpageResult[] = [];
        for (const p of readPagesByUrl.values()) {
          if (!p.ok) continue;
          const k = (p.finalUrl || p.url).toLowerCase();
          if (seenDigestUrls.has(k)) continue;
          seenDigestUrls.add(k);
          uniqueReadPages.push(p);
        }

        const readEvidenceDigest = uniqueReadPages
          .slice(0, 4)
          .map((p, idx) =>
            [
              `[OPENED SOURCE ${idx + 1}]`,
              `Title: ${p.title}`,
              `URL: ${p.finalUrl || p.url}`,
              `Domain: ${p.domain}`,
              p.publishedDate ? `Published: ${p.publishedDate}` : "",
              `Text (${p.wordCount} words, excerpt):`,
              p.text.slice(0, 1200),
            ]
              .filter(Boolean)
              .join("\n")
          )
          .join("\n\n---\n\n");

        const searchSnippetsDigest = [...discoveredByUrl.values()]
          .filter((d) => !readPagesByUrl.has(d.url.toLowerCase()))
          .slice(0, 4)
          .map(
            (d, idx) =>
              `[SNIPPET ${idx + 1}] ${d.title} (${d.domain}) | URL: ${d.url} | ${d.snippet.slice(0, 220)}`
          )
          .join("\n");

        const synthMessages: DeepSeekChatMessage[] = [
          {
            role: "system",
            content: [
              "You are the Autonomous Research Synthesizer for SHAA Productions.",
              "Keep internal reasoning very brief (under 120 words) and output compact STRICT JSON immediately.",
              "Cross-compare the REAL opened webpages below. Cite ONLY exact URLs that appear verbatim in the evidence below. NEVER invent URLs or facts.",
              `Write concisely in ${language === "id" ? "Bahasa Indonesia" : "English"}: 1 paragraph executiveSummary (max 350 chars), 4-5 verifiedFacts (with supportingUrls & confidence high/medium/low), 1-2 conflictingOrUncertainPoints, and 2-4 sources.`,
            ].join("\n"),
          },
          {
            role: "user",
            content: [
              `Topic: ${topic}`,
              `Queries: ${queriesExecuted.join(" | ")}`,
              "",
              "=== OPENED & READ WEBPAGES ===",
              readEvidenceDigest || "(none)",
              "",
              "=== ADDITIONAL SNIPPETS ===",
              searchSnippetsDigest || "(none)",
              "",
              'Output ONLY valid JSON: {"executiveSummary":"...","verifiedFacts":[{"claim":"...","confidence":"high|medium|low","supportingUrls":["exact_url"],"verificationNote":"..."}],"conflictingOrUncertainPoints":["..."],"sources":[{"title":"...","sourceUrl":"exact_url","publisher":"...","publishedDate":"...","summary":"...","keyFacts":["..."]}]}',
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ];

        const synthTurn = await adapter.createChatCompletion({
          messages: synthMessages,
          temperature: 0.2,
          maxTokens: 8192,
          timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekResearchSynthesis,
          retry: { maxAttempts: 1 },
        });
        addUsage(synthTurn.usage);
        if (synthTurn.finishReason === "length") {
          steps.push({
            stepIndex: steps.length + 1,
            phase: "synthesize",
            toolName: "submit_research_report",
            summary: `Synthesis output truncated (finish_reason=length; completion_tokens=${synthTurn.usage.completionTokens}) — partial JSON discarded safely; using grounded page evidence.`,
            durationMs: synthTurn.durationMs,
          });
          console.warn(
            `[SHAA Research] Synthesis truncated (finish_reason=length; completion_tokens=${synthTurn.usage.completionTokens}) — discarding partial JSON safely.`
          );
        } else if (synthTurn.content.trim()) {
          const checked = autonomousResearchSynthesisSchema.safeParse(
            JSON.parse(extractJsonString(synthTurn.content))
          );
          if (checked.success) {
            finalSynthesis = checked.data;
            steps.push({
              stepIndex: steps.length + 1,
              phase: "synthesize",
              toolName: "submit_research_report",
              summary: `Synthesized ${checked.data.verifiedFacts.length} cross-checked facts across ${checked.data.sources.length} real sources.`,
              durationMs: synthTurn.durationMs,
            });
          } else {
            console.warn(
              `[SHAA Research] Synthesis schema issues: ${checked.error.issues
                .map((i) => `${i.path.join(".")}: ${i.message}`)
                .join("; ")}`
            );
          }
        } else {
          console.warn(
            `[SHAA Research] Synthesis returned empty content (finishReason=${synthTurn.finishReason ?? "unknown"}).`
          );
        }
      } catch (err) {
        console.warn(
          `[SHAA Research] Synthesis turn fallback triggered: ${err instanceof Error ? err.message : "unknown"}`
        );
      }
    }
  }

  // Strict Zero-Hallucination URL Grounding Guard:
  // Only URLs genuinely returned by web_search or read_webpage in this session may be cited!
  const allowedUrlCanonical = new Map<string, string>();
  for (const [k, item] of discoveredByUrl.entries()) {
    allowedUrlCanonical.set(k, item.url);
  }
  for (const [k, page] of readPagesByUrl.entries()) {
    allowedUrlCanonical.set(k, page.finalUrl || page.url);
  }

  const resolveGroundedUrl = (rawUrl: string): string | null => {
    const norm = normalizeSearchUrl(rawUrl);
    if (!norm) return null;
    return allowedUrlCanonical.get(norm.toLowerCase()) ?? null;
  };

  const accessedDate = new Date().toISOString().slice(0, 10);
  let groundedSources: AutonomousResearchSource[] = [];
  let groundedFacts: VerifiedResearchFact[] = [];
  let executiveSummary = "";
  let conflictingOrUncertainPoints: string[] = [];

  if (finalSynthesis) {
    executiveSummary = finalSynthesis.executiveSummary;
    conflictingOrUncertainPoints = finalSynthesis.conflictingOrUncertainPoints;

    const seenSourceUrls = new Set<string>();
    for (const src of finalSynthesis.sources) {
      const grounded = resolveGroundedUrl(src.sourceUrl);
      if (!grounded) continue;
      const key = grounded.toLowerCase();
      if (seenSourceUrls.has(key)) continue;
      seenSourceUrls.add(key);

      const discovered = discoveredByUrl.get(key);
      const readPage = readPagesByUrl.get(key);
      const openedAndRead = Boolean(readPage?.ok);
      groundedSources.push({
        title: src.title || readPage?.title || discovered?.title || extractDomainFromUrl(grounded),
        sourceUrl: grounded,
        publisher: src.publisher || readPage?.domain || discovered?.domain || extractDomainFromUrl(grounded),
        publishedDate: src.publishedDate || readPage?.publishedDate || discovered?.publishedDate || "",
        accessedDate,
        summary: src.summary,
        keyFacts: src.keyFacts,
        verified: openedAndRead || src.keyFacts.length > 0,
        openedAndRead,
        engines: discovered
          ? [...new Set([discovered.engine, ...(discovered.upstreamEngines ?? [])])]
          : ["web_reader"],
      });
    }

    // Ensure every successfully read webpage is represented even if omitted by the model
    for (const page of readPagesByUrl.values()) {
      if (!page.ok) continue;
      const url = page.finalUrl || page.url;
      if (seenSourceUrls.has(url.toLowerCase())) continue;
      seenSourceUrls.add(url.toLowerCase());
      const discovered = discoveredByUrl.get(page.url.toLowerCase());
      groundedSources.push({
        title: page.title || discovered?.title || page.domain,
        sourceUrl: url,
        publisher: page.domain,
        publishedDate: page.publishedDate ?? discovered?.publishedDate ?? "",
        accessedDate,
        summary: page.excerpt || page.text.slice(0, 320),
        keyFacts: [],
        verified: true,
        openedAndRead: true,
        engines: discovered ? [discovered.engine] : ["web_reader"],
      });
    }

    groundedFacts = finalSynthesis.verifiedFacts.map((fact) => {
      const safeUrls = [
        ...new Set(
          fact.supportingUrls
            .map(resolveGroundedUrl)
            .filter((u): u is string => Boolean(u))
        ),
      ];
      return {
        claim: fact.claim,
        confidence:
          safeUrls.length >= 2
            ? fact.confidence
            : safeUrls.length === 1 && fact.confidence === "high"
              ? "medium"
              : safeUrls.length === 0
                ? "low"
                : fact.confidence,
        supportingUrls: safeUrls,
        verificationNote: fact.verificationNote,
      };
    });
  } else {
    const fb = buildFallbackSynthesisFromEvidence({
      topic,
      language,
      discoveredByUrl,
      readPagesByUrl,
    });
    executiveSummary = fb.executiveSummary;
    groundedFacts = fb.verifiedFacts;
    conflictingOrUncertainPoints = fb.conflictingOrUncertainPoints;
    groundedSources = fb.sources;
  }

  const researchRecord = buildResearchRecordFromSynthesis({
    topic,
    executiveSummary,
    verifiedFacts: groundedFacts,
    conflictingOrUncertainPoints,
    sources: groundedSources,
  });

  return {
    researchPerformed: true,
    decisionReason,
    topic,
    language,
    contentType,
    searchBackendUsed: [...enginesUsedSet],
    usedSearxng,
    queriesExecuted,
    pagesRead: pagesReadLog,
    steps,
    executiveSummary,
    verifiedFacts: groundedFacts,
    conflictingOrUncertainPoints,
    sources: groundedSources,
    researchRecord,
    iterationsUsed,
    totalDurationMs: Math.max(0, now() - startedAt),
    llmUsage,
  };
}
