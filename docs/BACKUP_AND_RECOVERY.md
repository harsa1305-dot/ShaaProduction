# SHAA Productions — Backup, Recovery & Operations Runbook

## 1. Architecture Summary
SHAA Productions is a private, single-owner AI anime production studio:
- **Web App / API**: Next.js 16.5 App Router on Vercel (stateless serverless handlers; zero FFmpeg inside Vercel).
- **Database & Auth**: Supabase PostgreSQL + Supabase Auth + RLS (`public.owner_account` single-owner lock).
- **Private Media Storage**: Private Supabase Storage buckets (`mascots`, `references`, `audio`, `clips`, `subtitles`, `exports`) served only via short-lived owner-scoped signed URLs.
- **Media Assembly**: Separate local modular FFmpeg worker (`scripts/ffmpeg-worker.mjs`) with optimistic CAS lease-locking and temp workspace cleanup.

## 2. Database Backup & Recovery (Supabase)
1. **Scheduled Backups / PITR**:
   - In Supabase Dashboard → **Database → Backups**, verify daily automated backups (or Point-in-Time Recovery if on Pro/Team).
   - Before running any future SQL migration, trigger a manual logical dump (`pg_dump` or Dashboard snapshot) and record the timestamp in your owner rollout log.
2. **Migration Governance**:
   - Applied: `000001` through `000006`, plus `000008` (`20261206000008_phase4_master_enhancements.sql`).
   - Deferred: `000007` (`20261206000007_phase4_privilege_hardening.sql`) — keep deferred until Production runs the `service_role` logger code.
   - Optional / Unapplied: `000009` (performance indexes), `000010` (cost summary RPC).
   - NEVER re-run `000006` or `000008` blindly; inspect schema state first.
3. **Preview/Production Shared-DB Safety**:
   - `shouldPersistOperationalWrites()` fails **closed** in Vercel Preview: Preview `POST /api/providers/verify` skips `provider_logs` inserts and Preview `ProviderBalanceMonitorService` skips `provider_balance_snapshots` `live_cache` writes.

## 3. Private Storage Asset Inventory & Backup
Critical private buckets (all owner-prefixed `${ownerId}/...`):
- `mascots/` — Official v1 visual references for Neoz, Vara, Yuji (keep an offline master copy on owner's machine!).
- `references/` — Project-scoped NPC references and storyboard panels.
- `audio/` — Audition takes and localized voice takes (`id-ID` / `en-US`).
- `clips/` — Immediately archived MP4 clips from KiosAPI.com and Kiosapi.id (critical because Kiosapi.id URLs expire!).
- `subtitles/` — Episode and 30s TikTok teaser `.ass` subtitle files.
- `exports/` — Final assembled 1080p/720p episodes and 9:16 30s TikTok teasers.

## 4. Failed Clip, Timeout & Reconciliation Recovery
- **Completed clips (`status = 'completed'`)**: NEVER regenerated during resume or partial retry.
- **Failed clips (`status = 'failed'`)**: Retry ONLY failed clips (`mode: "retry_failed"` / `onlyFailed: true`). Bounded by `maxClipAttempts` (default `3`) and uses an attempt-scoped dispatch key (`:retry-N`) so legitimate retries proceed without duplicating completed clips.
- **Ambiguous timeouts (`status = 'needs_reconciliation'`)**: Orchestrator NEVER auto-submits a duplicate paid job. Inspect `GET /api/ops/diagnostics` and provider dashboard before manually reconciling job status.
- **Sticky fallback (`media_provider_state`)**: Switches to `kiosapi_id` ONLY on explicit primary `insufficient_balance`. After topping up KiosAPI.com, verify via free `GET /v1/models` and trigger manual reactivation in Settings/Usage.

## 5. FFmpeg Worker Crash & Stale Lease Recovery
1. Check worker readiness (zero cost): `npm run worker:ffmpeg`
2. Run offline mock worker self-test (zero cost): `npm run worker:ffmpeg:test`
3. If the worker crashes mid-job:
   - `production_jobs.lease_expires_at` expires automatically after the lease window (default 10 minutes).
   - The next worker tick (`npm run worker:ffmpeg:once` or `npm run worker:ffmpeg:poll`) automatically reclaims the stale lease via optimistic CAS without losing archived clips.
   - Temp directories under the worker temp root are cleaned in `finally`; delete any leftover orphaned temp folders only after confirming no FFmpeg process is running.

## 6. Secret Rotation Procedure
Rotate secrets strictly inside Vercel Dashboard (**Project Settings → Environment Variables**) and local `.env.local` (NEVER commit `.env.local`):
1. Generate the new key in the provider dashboard (Sumopod, KiosAPI.com, Kiosapi.id, or Supabase).
2. Update the exact target scope (`Preview` vs `Production` — keep `DEEPSEEK_MODEL` split and `KIOS_ID_API_KEY` scoped as intended).
3. Trigger a fresh deployment so serverless functions load the rotated secret.
4. Click **`Uji Koneksi & Model ID`** in `/settings` (`$0.00 / Rp 0`) to confirm all 8 variables return green.
5. Revoke the old key in the provider dashboard.

## 7. Application Rollback (Vercel)
- Preview deployments never alter Production (`main`).
- To roll back Production after an eventual owner-approved promotion: open Vercel Dashboard → **Deployments** → select the last verified Production deployment (e.g., `dpl_Gmcus6x5mDygWDkpuCEunC4RdWtr`) → **Promote to Production**.
