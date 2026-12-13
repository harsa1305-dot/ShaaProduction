import dns from "node:dns/promises";
import net from "node:net";
import type { ReadWebpageResult } from "./types";

const USER_AGENT =
  "SHAA-Productions-AutonomousResearch/1.0 (+https://shaa-productions.vercel.app)";
const MAX_RESPONSE_BYTES = 1_500_000; // 1.5 MB ceiling per page
const MAX_REDIRECTS = 3;
const DEFAULT_MAX_TEXT_CHARS = 6_000;

export interface UrlReaderOptions {
  fetchImpl?: typeof fetch;
  dnsLookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>;
  timeoutMs?: number;
  maxTextChars?: number;
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to loopback, RFC1918 private,
 * link-local (including cloud metadata 169.254.169.254), CGNAT, or reserved ranges.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
  }

  if (net.isIPv4(ip)) {
    const octets = ip.split(".").map((x) => Number(x));
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local & AWS/GCP/Azure metadata
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true; // CGNAT
    if (a !== undefined && a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // Unique local
    if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
      return true; // Link-local fe80::/10
    }
    if (ip.startsWith("ff")) return true; // Multicast
    return false;
  }

  return true;
}

/**
 * Strict SSRF guard for autonomous URL fetching:
 * - Allows only http/https
 * - Blocks localhost, *.local, *.internal, private/reserved IPs, and DNS records resolving to private IPs.
 */
export async function assertSafePublicWebUrl(
  rawUrl: string,
  dnsLookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL format.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Disallowed URL scheme: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    throw new Error(`Blocked internal/localhost hostname: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked private or reserved IP address: ${host}`);
    }
    return parsed;
  }

  const lookup =
    dnsLookupImpl ??
    (async (hostname: string) => dns.lookup(hostname, { all: true, verbatim: true }));

  const addresses = await lookup(host);
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`DNS resolution failed for ${host}`);
  }
  for (const record of addresses) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`Blocked DNS target resolving to private/reserved IP (${host})`);
    }
  }

  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, "-")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

export function extractReadableTextFromHtml(
  html: string,
  maxChars = DEFAULT_MAX_TEXT_CHARS
): { title: string; excerpt: string; text: string; publishedDate: string | null } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim().slice(0, 220)
    : "";

  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i) ??
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  const metaDesc = metaDescMatch?.[1]
    ? decodeHtmlEntities(metaDescMatch[1]).replace(/\s+/g, " ").trim()
    : "";

  const pubDateMatch =
    html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i);
  const publishedDate = pubDateMatch?.[1] ? pubDateMatch[1].trim().slice(0, 32) : null;

  // Prefer <article> or <main> content if substantive
  const articleMatch =
    html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ??
    html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const rawBody =
    articleMatch?.[1] && articleMatch[1].length > 400 ? articleMatch[1] : html;

  const cleaned = decodeHtmlEntities(
    rawBody
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
      .replace(/<(?:nav|footer|header|aside|form)\b[\s\S]*?<\/(?:nav|footer|header|aside|form)>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|br|section|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const text = cleaned.slice(0, maxChars).trim();
  const excerpt = (metaDesc || text.slice(0, 360)).slice(0, 360).trim();

  return { title, excerpt, text, publishedDate };
}

function detectAntiBotGate(status: number, htmlSnippet: string): boolean {
  if (status === 403 || status === 429) {
    if (
      /cloudflare|just a moment|verify you are human|captcha|recaptcha|hcaptcha|turnstile|access denied/i.test(
        htmlSnippet
      )
    ) {
      return true;
    }
  }
  return (
    /<title[^>]*>[^<]*(just a moment|attention required|verify you are human|robot or human)/i.test(
      htmlSnippet
    )
  );
}

/**
 * Clean fast path for Wikipedia article URLs using official MediaWiki plaintext extract API.
 */
async function readWikipediaArticle(
  parsedUrl: URL,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxTextChars: number
): Promise<ReadWebpageResult | null> {
  const m = parsedUrl.hostname.match(/^([a-z]{2})\.wikipedia\.org$/i);
  if (!m || !parsedUrl.pathname.startsWith("/wiki/")) return null;
  const wikiLang = m[1]!.toLowerCase();
  const pageTitle = decodeURIComponent(parsedUrl.pathname.slice("/wiki/".length)).replace(
    /_/g,
    " "
  );
  if (!pageTitle) return null;

  const apiUrl = new URL(`https://${wikiLang}.wikipedia.org/w/api.php`);
  apiUrl.searchParams.set("action", "query");
  apiUrl.searchParams.set("prop", "extracts");
  apiUrl.searchParams.set("explaintext", "1");
  apiUrl.searchParams.set("titles", pageTitle);
  apiUrl.searchParams.set("redirects", "1");
  apiUrl.searchParams.set("format", "json");

  const res = await fetchImpl(apiUrl.toString(), {
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;

  const data = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          title?: string;
          extract?: string;
          missing?: string;
        }
      >;
    };
  };
  const page = Object.values(data.query?.pages ?? {})[0];
  if (!page || page.missing !== undefined || !page.extract) return null;

  const text = page.extract.trim().slice(0, maxTextChars);
  const words = text.split(/\s+/).filter(Boolean).length;
  return {
    ok: true,
    url: parsedUrl.toString(),
    finalUrl: parsedUrl.toString(),
    title: page.title || pageTitle,
    domain: parsedUrl.hostname.toLowerCase(),
    contentType: "text/plain",
    publishedDate: null,
    excerpt: text.slice(0, 360),
    text,
    wordCount: words,
    fetchedAt: new Date().toISOString(),
    error: null,
  };
}

async function readResponseTextCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return (await response.text()).slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
      total += Math.min(value.byteLength, remaining);
      if (total >= maxBytes) break;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/**
 * Automatically opens and extracts readable text from ANY public web URL returned by search.
 * Enforces SSRF guards, manual redirect validation, response byte caps, and honest anti-bot reporting.
 */
export async function readAutonomousWebpage(
  rawUrl: string,
  options: UrlReaderOptions = {}
): Promise<ReadWebpageResult> {
  const fetchedAt = new Date().toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxTextChars = options.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS;

  let currentUrl: URL;
  try {
    currentUrl = await assertSafePublicWebUrl(rawUrl, options.dnsLookupImpl);
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: rawUrl,
      title: "",
      domain: "",
      contentType: "",
      excerpt: "",
      text: "",
      wordCount: 0,
      fetchedAt,
      error: err instanceof Error ? err.message : "URL blocked by SSRF safety guard.",
    };
  }

  // Fast clean Wikipedia MediaWiki API reader (no HTML nav noise)
  try {
    const wikiResult = await readWikipediaArticle(
      currentUrl,
      fetchImpl,
      timeoutMs,
      maxTextChars
    );
    if (wikiResult) return wikiResult;
  } catch {
    // Fall through to standard HTTP reader
  }

  let response: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html, application/xhtml+xml, text/plain;q=0.9, application/json;q=0.5",
          "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return {
        ok: false,
        url: rawUrl,
        finalUrl: currentUrl.toString(),
        title: "",
        domain: currentUrl.hostname.toLowerCase(),
        contentType: "",
        excerpt: "",
        text: "",
        wordCount: 0,
        fetchedAt,
        error: err instanceof Error ? err.message : "Network error while reading page.",
      };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === MAX_REDIRECTS) {
        return {
          ok: false,
          url: rawUrl,
          finalUrl: currentUrl.toString(),
          title: "",
          domain: currentUrl.hostname.toLowerCase(),
          contentType: "",
          excerpt: "",
          text: "",
          wordCount: 0,
          fetchedAt,
          error: "Too many redirects or missing redirect Location header.",
        };
      }
      const nextUrlStr = new URL(location, currentUrl).toString();
      try {
        currentUrl = await assertSafePublicWebUrl(nextUrlStr, options.dnsLookupImpl);
      } catch (err) {
        return {
          ok: false,
          url: rawUrl,
          finalUrl: nextUrlStr,
          title: "",
          domain: currentUrl.hostname.toLowerCase(),
          contentType: "",
          excerpt: "",
          text: "",
          wordCount: 0,
          fetchedAt,
          error:
            err instanceof Error
              ? `Redirect blocked by SSRF guard: ${err.message}`
              : "Redirect blocked by SSRF guard.",
        };
      }
      continue;
    }

    break;
  }

  if (!response) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title: "",
      domain: currentUrl.hostname.toLowerCase(),
      contentType: "",
      excerpt: "",
      text: "",
      wordCount: 0,
      fetchedAt,
      error: "No HTTP response received.",
    };
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const rawText = await readResponseTextCapped(response, MAX_RESPONSE_BYTES);

  if (detectAntiBotGate(response.status, rawText.slice(0, 4000))) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title: "",
      domain: currentUrl.hostname.toLowerCase(),
      contentType,
      excerpt: "",
      text: "",
      wordCount: 0,
      fetchedAt,
      error: `Source gated by anti-bot/CAPTCHA challenge (HTTP ${response.status}); skipped honestly.`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title: "",
      domain: currentUrl.hostname.toLowerCase(),
      contentType,
      excerpt: "",
      text: "",
      wordCount: 0,
      fetchedAt,
      error: `HTTP ${response.status} from source page.`,
    };
  }

  if (
    contentType &&
    !contentType.includes("text/html") &&
    !contentType.includes("application/xhtml") &&
    !contentType.includes("text/plain") &&
    !contentType.includes("application/json")
  ) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title: "",
      domain: currentUrl.hostname.toLowerCase(),
      contentType,
      excerpt: "",
      text: "",
      wordCount: 0,
      fetchedAt,
      error: `Unsupported non-text content-type: ${contentType}`,
    };
  }

  if (contentType.includes("text/plain") || contentType.includes("application/json")) {
    const text = rawText.trim().slice(0, maxTextChars);
    return {
      ok: text.length > 0,
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title: currentUrl.hostname,
      domain: currentUrl.hostname.toLowerCase(),
      contentType,
      publishedDate: null,
      excerpt: text.slice(0, 360),
      text,
      wordCount: text.split(/\s+/).filter(Boolean).length,
      fetchedAt,
      error: text.length > 0 ? null : "Empty text response.",
    };
  }

  const extracted = extractReadableTextFromHtml(rawText, maxTextChars);
  const wordCount = extracted.text.split(/\s+/).filter(Boolean).length;

  return {
    ok: wordCount >= 15,
    url: rawUrl,
    finalUrl: currentUrl.toString(),
    title: extracted.title || currentUrl.hostname,
    domain: currentUrl.hostname.toLowerCase().replace(/^www\./, ""),
    contentType: contentType || "text/html",
    publishedDate: extracted.publishedDate,
    excerpt: extracted.excerpt,
    text: extracted.text,
    wordCount,
    fetchedAt,
    error: wordCount >= 15 ? null : "Page contained too little readable text (likely JS-only or empty).",
  };
}
