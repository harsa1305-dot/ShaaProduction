# SHAA Productions — Panduan Pembuatan Supabase Staging Environment

Dokumen ini adalah panduan manual bagi Owner untuk membangun proyek **Supabase Staging** yang **100% terpisah** dari Supabase Production sehingga pengujian Vercel Preview dan Local Manual FFmpeg Worker tidak pernah menyentuh database, antrean pekerjaan, maupun Storage Production.

> **Aturan Mutlak Isolasi:**
> - **JANGAN** menyalin `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, atau `SUPABASE_SECRET_KEY` milik Production ke Staging atau Vercel Preview.
> - **JANGAN** menjalankan migrasi SQL di Production tanpa persetujuan terpisah.
> - **JANGAN** mengaktifkan paid video/voice generation saat uji Staging (`PAID_VIDEO_GENERATION_ENABLED` & `PAID_VOICE_GENERATION_ENABLED` tetap `false`).

---

## 1. Membuat Proyek Supabase Staging Baru

1. Masuk ke [Supabase Dashboard](https://supabase.com/dashboard).
2. Klik **New Project** pada organisasi Anda.
3. Isi konfigurasi:
   - **Name:** `shaa-productions-staging`
   - **Database Password:** buat password kuat baru (berbeda dari Production) dan simpan di password manager pribadi.
   - **Region:** pilih region yang sama dengan Production (atau terdekat dengan lokasi owner, mis. `ap-southeast-1` / Singapore jika utama di Asia Tenggara).
4. Tunggu proyek selesai dibuat hingga status **Active / Healthy**.

---

## 2. Kredensial & Identitas yang Harus Diperoleh dari Dashboard Staging

Buka **Project Settings → General** dan **Project Settings → API / API Keys** pada proyek `shaa-productions-staging`, lalu catat:

| Nilai dari Dashboard Supabase Staging | Lokasi di Dashboard | Dipakai untuk Variabel Env |
|---|---|---|
| **Project Reference ID** (20 karakter alfanumerik, mis. `<staging_ref>`) | Project Settings → General → Reference ID | `EXPECTED_SUPABASE_PROJECT_REF` (dan bagian dari `SUPABASE_URL`) |
| **Project URL** (`https://<staging_ref>.supabase.co`) | Project Settings → Data API → Project URL | `SUPABASE_URL` |
| **Publishable / Anon Key** (`sb_publishable_...` atau JWT `anon`) | Project Settings → API Keys → Publishable key | `SUPABASE_PUBLISHABLE_KEY` |
| **Secret / Service Role Key** (`sb_secret_...` atau JWT `service_role`) | Project Settings → API Keys → Secret key | `SUPABASE_SECRET_KEY` |

Catat juga **Project Reference ID milik Production** (hanya Reference ID 20 karakter — **BUKAN** secret key!) dari **Project Settings → General** proyek Production untuk diisi ke:
- `FORBIDDEN_SUPABASE_PROJECT_REF=<production_project_ref>`

---

## 3. Daftar & Urutan Penerapan Migrasi SQL pada Staging

Jalankan file migrasi di **SQL Editor** proyek **Supabase Staging** secara berurutan (satu per satu, pastikan setiap eksekusi sukses sebelum lanjut):

| Urutan | File Migrasi | Status pada Staging Baru | Catatan Teknis |
| :---: |---|---|---|
| 1 | `supabase/migrations/20261206000001_phase1_foundation.sql` | **Wajib** | Tabel inti (`users`, `user_settings`, `projects`, `series`, `episodes`, `scripts`, `scenes`, `cost_records`, `provider_logs`, dll.) + RLS dasar. |
| 2 | `supabase/migrations/20261206000002_phase2_voice_engine.sql` | **Wajib** | Voice Engine, Voice Identity Bible, `voice_profiles`, `voice_auditions`, `audio_assets`. |
| 3 | `supabase/migrations/20261206000003_single_owner_security.sql` | **Wajib** | Lock single-owner & keamanan akses tabel inti. |
| 4 | `supabase/migrations/20261206000004_owner_login_identity.sql` | **Wajib** | Identitas login owner & verifikasi akses tunggal. |
| 5 | `supabase/migrations/20261206000005_phase3_video_provider_router.sql` | **Wajib** | Routing video provider (KiosAPI.com primary + Kiosapi.id strict fallback) & state. |
| 6 | `supabase/migrations/20261206000006_phase4_anime_production.sql` | **Wajib** | Tabel produksi (`production_runs`, `production_clips`, `production_jobs`, `video_assets`, `subtitles`, `production_timelines`, `production_publishing_packages`, dll.) + 6 private Storage buckets (`clips`, `audio`, `subtitles`, `exports`, `mascots`, `references`). |
| 7 | `supabase/migrations/20261206000008_phase4_master_enhancements.sql` | **Wajib (Sebelum 000007)** | Multi-character cast (`project_cast_members`), nullable `presenter_slug`, `generation_resolution`, rerun-safe backfill. Tidak bergantung pada `000007`. |
| 8 | `supabase/migrations/20261206000009_phase4_performance_indexes.sql` | **Wajib** | Index performa lock-safe (`CONCURRENTLY` / non-blocking — jalankan di luar blok transaksi jika diminta SQL Editor). |
| 9 | `supabase/migrations/20261206000010_phase4_cost_ledger_summary_rpc.sql` | **Wajib** | RPC `get_owner_cost_ledger_summary` dengan validasi owner aktif & hak `EXECUTE` ketat. |
| 10 | `supabase/migrations/20261206000011_owner_spending_controls.sql` | **Wajib untuk Uji Spending Controls** | 7 kolom `spending_*` pada `public.user_settings`, 4 CHECK constraints, dan trigger `BEFORE INSERT OR UPDATE OR DELETE` `trg_user_settings_protect_spending`. **Diuji di Staging terlebih dahulu sebelum Production.** |
| 11 | `supabase/migrations/20261206000007_phase4_privilege_hardening.sql` | **Opsional / Uji Khusus di Staging** | Di Production masih ditunda selama build Production lama belum kompatibel dengan `service_role` provider logger. Pada **Staging baru** yang hanya menjalankan branch terbaru `phase4/anime-production`, boleh diuji setelah langkah #10 untuk verifikasi kompatibilitas penuh dengan `000011`. |

> **Verifikasi Private Storage Buckets di Staging:**
> Setelah migrasi `000006`, buka **Storage → Buckets** di Supabase Staging dan pastikan keenam bucket berikut ada dan berstatus **Private** (`public = false`):
> `clips`, `audio`, `subtitles`, `exports`, `mascots`, `references`.
> Periksa juga batas maksimum ukuran file bucket `exports` di Storage Settings (Free tier default 50 MB; untuk uji video 10 menit 358–373 MB diperlukan batas objek yang mencukupi atau uji awal memakai klip pendek < 50 MB).

---

## 4. Membuat Akun Owner Khusus Staging

1. Jangan menyalin akun atau data pengguna dari Production.
2. Setelah Vercel Preview diarahkan ke Supabase Staging (Bagian 6), buka halaman `/login` pada URL **Vercel Preview** (atau jalankan dev lokal terhadap Staging).
3. Daftarkan tepat **1 akun owner khusus Staging** (mis. email khusus testing Anda + password baru).
4. Verifikasi bahwa setelah 1 akun owner berhasil dibuat, formulir registrasi langsung terkunci (`single-owner lock`) dan hanya mengizinkan login owner tersebut.

---

## 5. Konfigurasi File Lokal Worker `.env.staging.local` (Fail-Closed Guard)

Buat file `.env.staging.local` di root proyek lokal (sudah otomatis diabaikan Git lewat aturan `.env*.local` pada `.gitignore`):

```env
# === SUPABASE STAGING ONLY (JANGAN PERNAH ISI KREDENSIAL PRODUCTION) ===
SUPABASE_URL=https://<staging_project_ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<staging_publishable_key>
SUPABASE_SECRET_KEY=<staging_secret_key>

# === FAIL-CLOSED WORKER TARGET GUARDS (WAJIB) ===
EXPECTED_SUPABASE_PROJECT_REF=<staging_project_ref>
FORBIDDEN_SUPABASE_PROJECT_REF=<production_project_ref>

# === LOCAL WINDOWS FFMPEG BINARY ===
FFMPEG_PATH=C:\Users\hp\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.1-full_build\bin\ffmpeg.exe
# FFMPEG_FONT_FILE=C:\Windows\Fonts\arial.ttf
```

### Verifikasi Isolasi Sebelum Worker Boleh Aktif

Jalankan **hanya preflight** terlebih dahulu (zero job claim, zero write):

```powershell
node scripts/ffmpeg-worker.mjs --env-file=.env.staging.local --check
```

Pastikan output menampilkan:
- Masked project ref milik **Staging** (`xxxx****yyyy`), **BUKAN** ref Production.
- Status FFmpeg binary `available: true` dan `exit code 0`.
- Worker **dilarang** memakai `.env.local` saat `--env-file=.env.staging.local` diberikan; jika `EXPECTED_SUPABASE_PROJECT_REF` kosong/salah atau cocok dengan `FORBIDDEN_SUPABASE_PROJECT_REF`, worker otomatis berhenti dengan `exit code 1`.

---

## 6. Konfigurasi Environment Variables Vercel Preview (Branch `phase4/anime-production`)

Buka **Vercel Dashboard → Project `shaa-productions` → Settings → Environment Variables**.
Pastikan setiap variabel Preview di bawah ini memiliki **Target = `Preview` saja** dan **Git Branch Filter = `phase4/anime-production`** (jangan ubah entri **Production**!):

| Nama Variabel | Target Environment | Branch Filter | Sumber Nilai |
|---|---|---|---|
| `SUPABASE_URL` | `Preview` only | `phase4/anime-production` | URL proyek **Staging** (`https://<staging_ref>.supabase.co`) |
| `SUPABASE_PUBLISHABLE_KEY` | `Preview` only | `phase4/anime-production` | Publishable key proyek **Staging** |
| `SUPABASE_SECRET_KEY` | `Preview` only | `phase4/anime-production` | Secret key proyek **Staging** |
| `DEEPSEEK_MODEL` | `Preview` only | `phase4/anime-production` | `deepseek-v4-flash` (sudah terpisah dari Production) |
| `DEEPSEEK_API_KEY` | `Preview` (+ Production existing) | — | Pertahankan konfigurasi yang sudah ada (jangan tampilkan/salin ulang jika sudah terpasang) |
| `MINIMAX_API_KEY` | `Preview` (+ Production existing) | — | Pertahankan konfigurasi yang sudah ada |
| `MINIMAX_MODEL` | `Preview` (+ Production existing) | — | `MiniMax-H3` |
| `KIOS_ID_API_KEY` | `Preview` only | `phase4/anime-production` | Pertahankan konfigurasi Preview-only yang sudah ada |
| `KIOSAPI_ID_BASE_URL` | `Preview` | `phase4/anime-production` | `https://api.kiosapi.id/v1` |
| `KIOSAPI_ID_TTS_MODEL` | `Preview` | `phase4/anime-production` | `minimax/speech-2.8-turbo` |
| `KIOSAPI_ID_TTS_HD_MODEL` | `Preview` | `phase4/anime-production` | `minimax/speech-2.8-hd` |
| `KIOSAPI_ID_VIDEO_MODEL` | `Preview` | `phase4/anime-production` | `minimax/h3` |
| `KIOSAPI_ID_VIDEO_I2V_MODEL` | `Preview` | `phase4/anime-production` | `minimax/h3-i2v` |

> **Catatan:** Jangan menambahkan `FFMPEG_PATH`, `FFMPEG_FONT_FILE`, `EXPECTED_SUPABASE_PROJECT_REF`, atau `FORBIDDEN_SUPABASE_PROJECT_REF` ke Vercel — keempat variabel tersebut khusus untuk Local Manual FFmpeg Worker di laptop Windows.

---

## 7. Checklist Ringkas Owner

- [ ] Proyek `shaa-productions-staging` aktif di Supabase Dashboard.
- [ ] Reference ID Staging + URL + Publishable Key + Secret Key sudah dicatat secara privat.
- [ ] Reference ID Production (hanya ref, bukan key) sudah dicatat untuk `FORBIDDEN_SUPABASE_PROJECT_REF`.
- [ ] Migrasi `000001`–`000006`, `000008`–`000011` (dan opsional `000007`) berhasil dijalankan di SQL Editor Staging.
- [ ] 6 private Storage buckets (`clips`, `audio`, `subtitles`, `exports`, `mascots`, `references`) terverifikasi `private`.
- [ ] Vercel Preview env vars (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`) sudah diarahkan ke **Staging** khusus target `Preview` + branch `phase4/anime-production` (Production tidak tersentuh).
- [ ] Redeploy Preview setelah env Preview diperbarui, lalu buat 1 akun owner khusus Staging di `/login` Preview.
- [ ] File `.env.staging.local` dibuat lokal dan lolos `node scripts/ffmpeg-worker.mjs --env-file=.env.staging.local --check` dengan masked ref Staging.
- [ ] Uji `/settings` → `Uji Koneksi & Model ID`, `/usage` → simpan Spending Controls (uji cold start), `/create` → Informational Auto/Manual, `/review`, dan `/production` (`plan_only`, `$0.00`).
