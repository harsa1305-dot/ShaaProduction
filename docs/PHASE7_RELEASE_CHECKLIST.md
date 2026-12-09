# SHAA Productions — Phase 7 Release Readiness Checklist

## 1. Hard Execution & Cost Safety Gates
- [x] `PAID_VIDEO_GENERATION_ENABLED === false` (server boundary enforced; `$0.00 USD / Rp 0 IDR` spent).
- [x] `PAID_VOICE_GENERATION_ENABLED === false` (server boundary enforced; `$0.00 USD / Rp 0 IDR` spent).
- [x] ElevenLabs remains disabled (`activeProvider: false`).
- [x] Mascot Voice IDs (Neoz, Vara, Yuji) are NOT auto-locked; distinct-ID collision guard returns HTTP `409 VOICE_ID_CONFLICT`.
- [x] Multi-user SaaS checkout & automated QRIS gateway remain OFF (`multiUserSaasCheckoutEnabled: false`, `automatedPaymentGatewayActive: false`, `fakeQrisGenerated: false`).
- [x] Automated social media posting remains OFF (`autoPublishEnabled: false`).

## 2. Security & Environment Isolation
- [x] Single-owner auth + Supabase RLS intact (`requireVerifiedOwnerApi`, `assertNoClientUserIdOverride`).
- [x] Global HTTP security headers configured in `next.config.ts` (`CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `HSTS`).
- [x] All API routes emit `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`.
- [x] Bounded sliding-window rate limits wired to login and sensitive API routes.
- [x] Fail-closed `shouldPersistOperationalWrites()` isolates Vercel Preview from mutating shared Supabase (`provider_logs` and `provider_balance_snapshots` `live_cache`).
- [x] Runtime environment indicator (`LOCAL` / `PREVIEW` / `PROD`) visible in StudioShell without leaking secrets.

## 3. Creative Canon & Production Engine Integrity
- [x] Official mascot visual canon `v1` unchanged; visual `v2` candidates remain unapproved.
- [x] Owner-approved personality directives preserved: Neoz (`KEEP`), Vara (`SOFTEN`), Yuji (`CHAOS`), Neoz + Vara (`NO ROMANCE`).
- [x] Strict cast discipline enforced (`enforceProjectCastDiscipline` — unselected Neoz is never injected).
- [x] Storyboard cinematography panels & clean TV anime framing wired into clip planning.
- [x] FFmpeg worker payload contract unified (`clipPaths`/`clips`, `subtitlePath`/`subtitleStoragePath`, `pad`/`crop_fill`) with exact `ShaaProduction` corner watermark + 2–5s centered ending text (`separateEndCard: false`).
- [x] Bounded clip retries (`maxClipAttempts`), attempt-scoped retry idempotency, completed-clip reuse, per-currency spending caps, and 30-second 9:16 TikTok teaser orchestration implemented.

## 4. Database & Deployment State
- [x] Zero new SQL migrations introduced across Phases 5–7.
- [x] Applied on Supabase: `000001`–`000006` and `000008`.
- [ ] Deferred (owner approval required after Production upgrade): `000007_phase4_privilege_hardening.sql`.
- [ ] Optional / unapplied (owner approval required): `000009` (indexes), `000010` (cost ledger RPC).
- [x] Vercel `main` & Production deployment (`dpl_Gmcus6x5mDygWDkpuCEunC4RdWtr`) untouched.

## 5. Remaining Owner Approval Gates Before Live Paid Production
1. **Live Voice Audition Budget (IDR)**: Owner approves enabling `PAID_VOICE_GENERATION_ENABLED` for Kiosapi.id auditions.
2. **Official Voice ID Locks**: Owner auditions & explicitly locks distinct Voice IDs for Neoz, Vara, and Yuji in `/review`.
3. **Live Video Test Budget (USD / IDR)**: Owner approves enabling `PAID_VIDEO_GENERATION_ENABLED` for a capped test episode.
4. **Optional Database Migrations**: Owner decides when to apply `000009` / `000010` and (post-Production deploy) `000007`.
5. **Production Promotion & Env Parity**: Owner approves promoting `phase4/anime-production` to `main` and setting `KIOS_ID_API_KEY` + `DEEPSEEK_MODEL=deepseek-v4-flash` on Production.
