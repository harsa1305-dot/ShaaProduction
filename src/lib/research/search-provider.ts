import type {
  ResearchSearchEngineId,
  SearchResultItem,
  WebSearchResponse,
} from "./types";

const USER_AGENT =
  "SHAA-Productions-AutonomousResearch/1.0 (+https://shaa-productions.vercel.app)";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "ref",
  "ref_src",
]);

export interface SearchProviderOptions {
  searxngBaseUrl?: string | null;
  searxngApiKey?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function normalizeSearchUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractDomainFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractXmlTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(regex);
  return m?.[1] ? decodeXmlEntities(m[1]) : "";
}

function extractBingTargetUrl(rawLink: string): string | null {
  try {
    const parsed = new URL(rawLink);
    const wrapped = parsed.searchParams.get("url");
    if (wrapped) {
      return normalizeSearchUrl(wrapped);
    }
    return normalizeSearchUrl(rawLink);
  } catch {
    return null;
  }
}

function reconstructOpenAlexAbstract(
  invertedIndex: Record<string, number[]> | null | undefined
): string {
  if (!invertedIndex || typeof invertedIndex !== "object") return "";
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && pos >= 0 && pos < 120) {
        pairs.push([pos, word]);
      }
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs
    .map((p) => p[1])
    .join(" ")
    .slice(0, 360)
    .trim();
}

/**
 * Primary Engine: Self-Hosted SearXNG JSON API (`GET ${SEARXNG_BASE_URL}/search?q=...&format=json`).
 * Aggregates DuckDuckGo, Bing, Brave, Wikipedia, arXiv, etc., cleanly without client-side scraping.
 */
async function searchViaSearxng(params: {
  baseUrl: string;
  apiKey?: string | null;
  query: string;
  language: "id" | "en";
  limit: number;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<SearchResultItem[]> {
  const cleanBase = params.baseUrl.trim().replace(/\/+$/, "");
  const searchUrl = new URL(`${cleanBase}/search`);
  searchUrl.searchParams.set("q", params.query);
  searchUrl.searchParams.set("format", "json");
  searchUrl.searchParams.set("language", params.language === "id" ? "id-ID" : "en-US");
  searchUrl.searchParams.set("safesearch", "1");

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const res = await params.fetchImpl(searchUrl.toString(), {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`SearXNG HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      content?: string;
      engines?: string[];
      publishedDate?: string | null;
    }>;
  };
  const out: SearchResultItem[] = [];
  for (const item of data.results ?? []) {
    const cleanUrl = item.url ? normalizeSearchUrl(item.url) : null;
    if (!cleanUrl || !item.title) continue;
    out.push({
      title: decodeXmlEntities(item.title),
      url: cleanUrl,
      snippet: decodeXmlEntities(item.content ?? "").slice(0, 380),
      engine: "searxng",
      upstreamEngines: Array.isArray(item.engines) ? item.engines.map(String) : undefined,
      domain: extractDomainFromUrl(cleanUrl),
      publishedDate: typeof item.publishedDate === "string" ? item.publishedDate : null,
    });
    if (out.length >= params.limit) break;
  }
  return out;
}

/**
 * Official MediaWiki Search API (free, open-source, zero-CAPTCHA, cloud-stable).
 */
async function searchViaWikipedia(params: {
  wikiLang: "id" | "en";
  query: string;
  limit: number;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<SearchResultItem[]> {
  const endpoint = new URL(`https://${params.wikiLang}.wikipedia.org/w/api.php`);
  endpoint.searchParams.set("action", "query");
  endpoint.searchParams.set("list", "search");
  endpoint.searchParams.set("srsearch", params.query);
  endpoint.searchParams.set("utf8", "");
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("srlimit", String(Math.max(1, Math.min(6, params.limit))));

  const res = await params.fetchImpl(endpoint.toString(), {
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Wikipedia (${params.wikiLang}) HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    query?: {
      search?: Array<{
        title?: string;
        snippet?: string;
        timestamp?: string;
      }>;
    };
  };

  const engineId: ResearchSearchEngineId =
    params.wikiLang === "id" ? "wikipedia_id" : "wikipedia_en";

  return (data.query?.search ?? [])
    .filter((entry) => typeof entry.title === "string" && entry.title.trim().length > 0)
    .map((entry) => {
      const title = entry.title!.trim();
      const url = `https://${params.wikiLang}.wikipedia.org/wiki/${encodeURIComponent(
        title.replace(/\s+/g, "_")
      )}`;
      return {
        title,
        url,
        snippet: decodeXmlEntities(entry.snippet ?? "").slice(0, 360),
        engine: engineId,
        domain: `${params.wikiLang}.wikipedia.org`,
        publishedDate: typeof entry.timestamp === "string" ? entry.timestamp.slice(0, 10) : null,
      };
    });
}

/**
 * Bing News RSS Search (free, open XML feed, zero-CAPTCHA, provides real publisher URLs across news domains).
 */
async function searchViaBingNewsRss(params: {
  query: string;
  language: "id" | "en";
  limit: number;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<SearchResultItem[]> {
  const endpoint = new URL("https://www.bing.com/news/search");
  endpoint.searchParams.set("q", params.query);
  endpoint.searchParams.set("format", "rss");
  if (params.language === "id") {
    endpoint.searchParams.set("setlang", "id");
  }

  const res = await params.fetchImpl(endpoint.toString(), {
    method: "GET",
    headers: {
      Accept: "application/rss+xml, application/xml, text/xml;q=0.9",
      "User-Agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Bing News RSS HTTP ${res.status}`);
  }
  const xml = await res.text();
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const results: SearchResultItem[] = [];

  for (const block of itemMatches) {
    const title = extractXmlTag(block, "title");
    const rawLink = extractXmlTag(block, "link");
    const description = extractXmlTag(block, "description");
    const pubDate = extractXmlTag(block, "pubDate");
    const targetUrl = rawLink ? extractBingTargetUrl(rawLink) : null;
    if (!title || !targetUrl) continue;

    results.push({
      title,
      url: targetUrl,
      snippet: description.slice(0, 360),
      engine: "bing_news_rss",
      domain: extractDomainFromUrl(targetUrl),
      publishedDate: pubDate || null,
    });
    if (results.length >= params.limit) break;
  }

  return results;
}

/**
 * OpenAlex Official Open-Source Scholarly Search API (free, open-source, zero-CAPTCHA).
 */
async function searchViaOpenAlex(params: {
  query: string;
  limit: number;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<SearchResultItem[]> {
  const endpoint = new URL("https://api.openalex.org/works");
  endpoint.searchParams.set("search", params.query);
  endpoint.searchParams.set("per-page", String(Math.max(1, Math.min(4, params.limit))));

  const res = await params.fetchImpl(endpoint.toString(), {
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`OpenAlex HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    results?: Array<{
      display_name?: string;
      doi?: string | null;
      id?: string;
      publication_year?: number;
      primary_location?: {
        landing_page_url?: string | null;
        source?: { display_name?: string | null } | null;
      } | null;
      abstract_inverted_index?: Record<string, number[]> | null;
    }>;
  };

  const results: SearchResultItem[] = [];
  for (const work of data.results ?? []) {
    const candidateUrl =
      work.primary_location?.landing_page_url ?? work.doi ?? work.id ?? null;
    const cleanUrl = candidateUrl ? normalizeSearchUrl(candidateUrl) : null;
    if (!cleanUrl || !work.display_name) continue;
    const venue = work.primary_location?.source?.display_name ?? "";
    const abstractText = reconstructOpenAlexAbstract(work.abstract_inverted_index);
    const snippet = [venue ? `[${venue}]` : "", abstractText]
      .filter(Boolean)
      .join(" ")
      .slice(0, 360);

    results.push({
      title: work.display_name.trim(),
      url: cleanUrl,
      snippet: snippet || `Scholarly work (${work.publication_year ?? "n.d."})`,
      engine: "openalex",
      domain: extractDomainFromUrl(cleanUrl),
      publishedDate: work.publication_year ? String(work.publication_year) : null,
    });
    if (results.length >= params.limit) break;
  }
  return results;
}

/**
 * DuckDuckGo Official Instant Answer JSON API (zero-CAPTCHA, free, open).
 */
async function searchViaDuckDuckGoInstant(params: {
  query: string;
  limit: number;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<SearchResultItem[]> {
  const endpoint = new URL("https://api.duckduckgo.com/");
  endpoint.searchParams.set("q", params.query);
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("no_html", "1");
  endpoint.searchParams.set("skip_disambig", "1");

  const res = await params.fetchImpl(endpoint.toString(), {
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`DuckDuckGo Instant HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: Array<{
      Text?: string;
      FirstURL?: string;
    }>;
  };

  const results: SearchResultItem[] = [];
  if (data.AbstractURL && data.AbstractText) {
    const clean = normalizeSearchUrl(data.AbstractURL);
    if (clean) {
      results.push({
        title: data.Heading || params.query,
        url: clean,
        snippet: data.AbstractText.slice(0, 360),
        engine: "duckduckgo_instant",
        domain: extractDomainFromUrl(clean),
      });
    }
  }
  for (const topic of data.RelatedTopics ?? []) {
    if (!topic.FirstURL || !topic.Text) continue;
    const clean = normalizeSearchUrl(topic.FirstURL);
    if (!clean) continue;
    results.push({
      title: topic.Text.split(" - ")[0]?.slice(0, 120) || params.query,
      url: clean,
      snippet: topic.Text.slice(0, 360),
      engine: "duckduckgo_instant",
      domain: extractDomainFromUrl(clean),
    });
    if (results.length >= params.limit) break;
  }
  return results;
}

/**
 * Executes a free, open-source web search for DeepSeek tool calls:
 * 1. Primary: Self-hosted SearXNG (`SEARXNG_BASE_URL`) when configured.
 * 2. Cloud-stable free open multi-engine fallback (Wikipedia ID/EN + Bing News RSS + OpenAlex + DDG Instant)
 *    whenever SearXNG is not configured or returns sparse results — ZERO paid search APIs and ZERO CAPTCHA bypassing.
 */
export async function executeAutonomousWebSearch(
  params: {
    query: string;
    language?: "id" | "en";
    focus?: "general" | "news" | "academic";
    limit?: number;
  },
  options: SearchProviderOptions = {}
): Promise<WebSearchResponse> {
  const started = Date.now();
  const query = params.query.trim().slice(0, 220);
  const language: "id" | "en" = params.language === "en" ? "en" : "id";
  const focus = params.focus ?? "general";
  const limit = Math.max(2, Math.min(10, params.limit ?? 8));
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const searxngBaseUrl = (
    options.searxngBaseUrl ??
    process.env.SEARXNG_BASE_URL ??
    ""
  ).trim();
  const searxngApiKey =
    options.searxngApiKey ?? process.env.SEARXNG_API_KEY ?? null;

  const enginesAttempted: ResearchSearchEngineId[] = [];
  const enginesSucceeded: ResearchSearchEngineId[] = [];
  const warnings: string[] = [];
  const rawResults: SearchResultItem[] = [];
  let usedSearxng = false;

  // Priority 1: Self-hosted SearXNG instance (if configured)
  if (searxngBaseUrl) {
    enginesAttempted.push("searxng");
    try {
      const searxResults = await searchViaSearxng({
        baseUrl: searxngBaseUrl,
        apiKey: searxngApiKey,
        query,
        language,
        limit,
        fetchImpl,
        timeoutMs,
      });
      if (searxResults.length > 0) {
        enginesSucceeded.push("searxng");
        usedSearxng = true;
        rawResults.push(...searxResults);
      } else {
        warnings.push("SearXNG returned 0 results; falling back to free open search APIs.");
      }
    } catch (err) {
      warnings.push(
        `SearXNG unavailable (${err instanceof Error ? err.message : "error"}); using free open search fallback.`
      );
    }
  }

  // Priority 2: Free, legitimate, zero-CAPTCHA open multi-engine fallback
  if (rawResults.length < Math.min(4, limit)) {
    const jobs: Array<{
      id: ResearchSearchEngineId;
      run: () => Promise<SearchResultItem[]>;
    }> = [];

    if (focus === "news") {
      jobs.push(
        {
          id: "bing_news_rss",
          run: () => searchViaBingNewsRss({ query, language, limit: 6, fetchImpl, timeoutMs }),
        },
        {
          id: language === "id" ? "wikipedia_id" : "wikipedia_en",
          run: () =>
            searchViaWikipedia({
              wikiLang: language,
              query,
              limit: 3,
              fetchImpl,
              timeoutMs,
            }),
        }
      );
    } else if (focus === "academic") {
      jobs.push(
        {
          id: "openalex",
          run: () => searchViaOpenAlex({ query, limit: 4, fetchImpl, timeoutMs }),
        },
        {
          id: "wikipedia_en",
          run: () =>
            searchViaWikipedia({ wikiLang: "en", query, limit: 3, fetchImpl, timeoutMs }),
        },
        {
          id: "wikipedia_id",
          run: () =>
            searchViaWikipedia({ wikiLang: "id", query, limit: 2, fetchImpl, timeoutMs }),
        }
      );
    } else {
      jobs.push(
        {
          id: "bing_news_rss",
          run: () => searchViaBingNewsRss({ query, language, limit: 4, fetchImpl, timeoutMs }),
        },
        {
          id: language === "id" ? "wikipedia_id" : "wikipedia_en",
          run: () =>
            searchViaWikipedia({
              wikiLang: language,
              query,
              limit: 3,
              fetchImpl,
              timeoutMs,
            }),
        },
        {
          id: language === "id" ? "wikipedia_en" : "wikipedia_id",
          run: () =>
            searchViaWikipedia({
              wikiLang: language === "id" ? "en" : "id",
              query,
              limit: 3,
              fetchImpl,
              timeoutMs,
            }),
        },
        {
          id: "openalex",
          run: () => searchViaOpenAlex({ query, limit: 2, fetchImpl, timeoutMs }),
        },
        {
          id: "duckduckgo_instant",
          run: () => searchViaDuckDuckGoInstant({ query, limit: 2, fetchImpl, timeoutMs }),
        }
      );
    }

    for (const job of jobs) enginesAttempted.push(job.id);

    const settled = await Promise.allSettled(jobs.map((j) => j.run()));
    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i]!;
      const job = jobs[i]!;
      if (outcome.status === "fulfilled") {
        if (outcome.value.length > 0) {
          enginesSucceeded.push(job.id);
          rawResults.push(...outcome.value);
        }
      } else {
        warnings.push(
          `${job.id}: ${outcome.reason instanceof Error ? outcome.reason.message : "failed"}`
        );
      }
    }
  }

  // Deduplicate by normalized URL and balance domain diversity (max 2 results per domain)
  const seenUrls = new Set<string>();
  const domainCount = new Map<string, number>();
  const deduped: SearchResultItem[] = [];

  for (const item of rawResults) {
    const key = item.url.toLowerCase();
    if (seenUrls.has(key)) continue;
    const domCount = domainCount.get(item.domain) ?? 0;
    if (domCount >= 2 && deduped.length >= 3) continue;
    seenUrls.add(key);
    domainCount.set(item.domain, domCount + 1);
    deduped.push(item);
    if (deduped.length >= limit) break;
  }

  return {
    query,
    results: deduped,
    enginesAttempted,
    enginesSucceeded,
    usedSearxng,
    warnings,
    durationMs: Date.now() - started,
  };
}
