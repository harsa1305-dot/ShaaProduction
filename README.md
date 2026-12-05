# SHAA Productions

> **Ideas into Extraordinary Stories.**  
> Private AI Anime Production Studio — Next.js + TypeScript + Supabase + DeepSeek V4.1 Flash (Sumopod) + MiniMax H3 (KiosAPI).

---

## Status Pengembangan

- **Phase 0 (Audit & Planning):** Selesai.
- **Phase 1 (Foundation):** Selesai (Fondasi Next.js 16 + TypeScript, Dark Cinematic UI, 6 menu navigasi responsif, Bilingual ID/EN, Single-Owner Supabase Auth + Proxy + RLS, migrasi 20 tabel PostgreSQL + 6 private Storage buckets, serta manajemen referensi visual maskot resmi **Neoz, Vara, Yuji**).
- **Phase 2 (AI Integration):** Selesai (Adapter Sumopod DeepSeek `deepseek-v4.1-flash-1017`, adapter KiosAPI `MiniMax-H3` + Image, strategi audio modular native + FFmpeg normalisasi, error taxonomy, bounded retry backoff, kalkulator biaya resmi, endpoint verifikasi gratis `POST /api/providers/verify`, dokumentasi teknis `docs/AI_INTEGRATION.md`, dan 28 unit tests mocked).
- **Phase 3–5:** Menunggu persetujuan untuk mulai bertahap.

---

## Menjalankan Secara Lokal

1. Salin `.env.example` menjadi `.env.local` dan isi 7 environment variables sesuai kredensial Anda (jangan pernah commit `.env.local`).
2. Jalankan migrasi SQL pada Supabase SQL Editor:
   - File: `supabase/migrations/20261206000001_phase1_foundation.sql`
   - Pastikan akun pemilik studio sudah dibuat di **Supabase Dashboard → Authentication → Users** (pendaftaran publik sengaja dinonaktifkan).
3. Install dependencies & jalankan development server:
   ```bash
   npm install
   npm run dev
   ```
4. Verifikasi kualitas lokal:
   ```bash
   npm run typecheck
   npm run lint
   npm test
   npm run build
   ```

---

## Catatan Arsitektur & Keamanan

- **7 Environment Variables Tetap:** `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `MINIMAX_API_KEY`, `MINIMAX_MODEL`.
- **Hardcoded Provider Base URLs (Backend):**
  - Sumopod: `https://ai.sumopod.com/v1`
  - KiosAPI: `https://kiosapi.com/v1`
- **Single-Owner Privacy:** Seluruh route studio dilindungi Next.js 16 `src/proxy.ts` + `supabase.auth.getUser()` + Row Level Security pada 20 tabel dan 6 private Storage buckets.
- **Tidak ada API berbayar** yang dijalankan tanpa persetujuan eksplisit pemilik studio.
