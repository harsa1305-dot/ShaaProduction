# SHAA Productions — Autonomous DeepSeek Internet Research & Self-Hosted SearXNG

## Architecture Overview

SHAA Productions implements genuine **Autonomous Web Research** powered by Sumopod DeepSeek (`deepseek-v4-flash`) with OpenAI-compatible backend tool calling (`web_search`, `read_webpage`, `submit_research_report`).

Users **never** need to supply URLs, articles, or special search commands. From a plain topic or creative idea, DeepSeek autonomously executes a bounded 6-stage loop:

1. **Search** — DeepSeek formulates its own keywords (Indonesian and/or English) and calls `web_search`.
2. **Read** — DeepSeek autonomously selects promising URLs and calls `read_webpage` (SSRF-hardened public reader with clean MediaWiki & HTML extraction and honest anti-bot/CAPTCHA skipping).
3. **Analyze** — Extracts dates, numbers, mechanisms, and key claims from actual page text (not snippets alone).
4. **Verify** — Cross-checks facts across independent sources and assigns `high` / `medium` / `low` confidence.
5. **Expand** — Runs targeted follow-up searches when initial context is incomplete or conflicting.
6. **Synthesize** — Emits grounded findings + verified citations (strictly filtered against actual URLs returned by tools in that session — zero hallucinated URLs) and feeds them straight into SHAA's AI Story Writer & AI Anime Director.

### Content-Type Policy
- **Informational Content**: Autonomous internet research runs **automatically** before DeepSeek story generation (and can also be triggered on demand in `/review` via `POST /api/research/autonomous`).
- **Entertainment Content**: Free to use pure creative imagination without mandatory web search (optional opt-in only if the owner wants factual inspiration).

---

## Search Engine Strategy (100% Free & Open-Source)

### Priority 1: Self-Hosted SearXNG (`SEARXNG_BASE_URL`)
Because SearXNG runs Python/WSGI and cannot execute inside Vercel Serverless Functions, it is designed to run on a lightweight separate container host (Docker on a free/low-cost VPS, Fly.io, Render, or private server) using the ready-to-deploy configuration in [`search/searxng/`](../search/searxng/):

1. Generate a random secret:
   ```bash
   openssl rand -hex 32
   ```
2. Launch SearXNG with JSON format enabled:
   ```bash
   cd search/searxng
   SEARXNG_SECRET="<your-64-hex-secret>" docker compose up -d
   ```
3. Verify JSON endpoint:
   ```bash
   curl "http://localhost:8080/search?q=kereta+cepat+whoosh&format=json"
   ```
4. Protect the private endpoint (reverse proxy bearer token or firewall) and configure in Vercel Production & `.env.local`:
   - `SEARXNG_BASE_URL=https://your-private-searxng-domain.example`
   - `SEARXNG_API_KEY=<optional-bearer-token>`

### Priority 2: Built-In Cloud-Stable Free Open Multi-Engine Fallback
Whenever `SEARXNG_BASE_URL` is not set (or temporarily unreachable), SHAA Productions automatically falls back to legitimate, free, zero-CAPTCHA open search APIs that run natively inside Vercel Serverless:

- **Wikipedia MediaWiki Search & Extract API** (`id.wikipedia.org` & `en.wikipedia.org`)
- **Bing News RSS Feed** (real decoded publisher URLs across current news outlets)
- **OpenAlex Open Scholarly API** (`api.openalex.org/works`)
- **DuckDuckGo Official Instant Answer JSON API** (`api.duckduckgo.com`)

## Security Safeguards
- **Owner-only API**: `POST /api/research/autonomous` requires `requireVerifiedOwnerApi()`, rate limiting, Zod validation, and rejects client-supplied `user_id`.
- **SSRF Hardening**: `readAutonomousWebpage()` blocks `localhost`, `*.local`, `*.internal`, private/loopback/link-local/metadata IPv4 & IPv6 ranges (including DNS resolution checks and re-validation across up to 3 manual redirect hops), caps downloads at 1.5 MB, and never bypasses CAPTCHAs or anti-bot gates.
- **Bounded Execution**: Hard caps (`maxIterations <= 6`, `maxSearches <= 5`, `maxPagesRead <= 5`, wall-clock budget `<= 55s`) prevent infinite loops and keep Vercel Serverless executions fast and reliable.
