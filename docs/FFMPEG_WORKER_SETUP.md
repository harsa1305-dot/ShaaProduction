# SHAA Productions — Local Manual FFmpeg Worker Setup (Arsitektur Aktif · $0.00/bln)

Arsitektur rendering resmi SHAA Productions adalah **LOCAL MANUAL FFmpeg WORKER**:
- **Website Next.js** berjalan di **Vercel** (`https://shaa-productions.vercel.app`).
- **Supabase** menyimpan database, antrean pekerjaan (`public.production_jobs`), dan private Storage (`clips`, `audio`, `subtitles`, `exports`).
- **FFmpeg Worker** dijalankan **secara manual oleh owner melalui terminal Windows lokal** menggunakan `npm run worker:ffmpeg:poll` (**\$0.00 / Rp 0** biaya server tambahan — tanpa Railway, Render, Vercel Daemons, atau VPS berbayar).
- Ketika terminal worker aktif, worker otomatis mengambil job dari antrean Supabase, menjalankan FFmpeg 9.1 (video concat, mixing multi-track audio `voice`/`bgm`/`sfx`, subtitle `.ass`, 2× watermark `ShaaProduction`, normalisasi `-14 LUFS`), lalu mengunggah MP4 final ke private bucket `exports` sehingga Production Room UI otomatis memperbarui status (auto-sync 5 detik) dan menampilkan pemutar video.

> **Penting:** Worker ini **tidak pernah** memanggil API berbayar (KiosAPI.com, Kiosapi.id, atau DeepSeek). Folder `worker/` (`Dockerfile`, `railway.json`, `vercel-daemon.example.json`) bersifat **opsional & tidak digunakan**.

---

## 1. Status Instalasi FFmpeg & Pemasangan Manual (Windows)

SHAA Productions **tidak** menginstal software secara otomatis. Untuk menjalankan assembly nyata (`--once` / `--poll`), pasang FFmpeg secara manual:

```powershell
winget install Gyan.FFmpeg
```

Setelah selesai, **tutup dan buka terminal baru**, lalu verifikasi:

```powershell
ffmpeg -version
```

---

## 2. Mode & Perintah CLI Worker (`scripts/ffmpeg-worker.mjs`)

Semua perintah menggunakan Node.js ESM bawaan (`node >= 20`, zero dependency tambahan di luar `@supabase/supabase-js` yang sudah ada di `package.json`):

| Perintah | Flag | Deskripsi | Membutuhkan FFmpeg? | Biaya |
| :--- | :--- | :--- | :---: | :---: |
| `npm run worker:ffmpeg:check` (atau `npm run worker:ffmpeg`) | `--check` | Preflight binary `ffmpeg` & env Supabase | Tidak | `$0.00` |
| `npm run worker:ffmpeg:test` | `--mock-self-test` | Self-test runtime in-memory (lease lock, stale-lease recovery, filtergraph, retry, temp cleanup) | Tidak (`realFfmpegExecuted: false`) | `$0.00` |
| `npm run worker:ffmpeg:once` | `--once` | Klaim & proses maksimal 1 job `video_assembly` / `teaser_assembly` | **Ya** | `$0.00` |
| `npm run worker:ffmpeg:poll` | `--poll=10` | Loop polling tiap 10 detik + heartbeat + graceful `SIGINT`/`SIGTERM` | **Ya** | `$0.00` |

Opsi tambahan & Fail-Closed Target Guard (Staging / Isolasi Lingkungan):

```powershell
# Preflight aman khusus Staging (tanpa pernah membaca atau fallback ke .env.local):
node scripts/ffmpeg-worker.mjs --env-file=.env.staging.local --check

# Contoh polling Staging (hanya setelah 6 gerbang verifikasi isolasi lulus):
node scripts/ffmpeg-worker.mjs --env-file=.env.staging.local --poll=15 --worker-id=shaa-staging-01 --lease-sec=300
```

Pengaman fail-closed yang wajib aktif pada `--check`, `--once`, dan `--poll`:
- `--env-file=<path>`: memuat file environment eksplisit saja; **dilarang memuat atau fallback ke `.env.local`** (jika file tidak ditemukan atau tidak valid, worker langsung berhenti dengan `exit code 1`).
- `EXPECTED_SUPABASE_PROJECT_REF`: **wajib diisi** dengan project reference Supabase target yang diizinkan (kosong atau tidak cocok → `exit code 1` sebelum inisialisasi queue adapter).
- `FORBIDDEN_SUPABASE_PROJECT_REF`: daftar project reference yang **selalu ditolak** (misalnya project ref Supabase Production — selalu menang bahkan jika `EXPECTED_SUPABASE_PROJECT_REF` ikut mengarah ke sana).
- Startup dan preflight hanya mencetak **masked project reference** (`xxxx****yyyy`), tidak pernah mencetak URL lengkap atau credential.

---

## 3. Arsitektur Keamanan & Reliabilitas

1. **Shell-Free Execution:** Selalu memanggil `child_process.execFile("ffmpeg", args, { shell: false })`.
2. **Path Safety & Batas Ukuran:**
   - Validasi prefix owner (`<user_id>/...`), menolak `..`, backslash, leading `/`, dan control chars.
   - `ensureSafeChildPath()` & `validateLocalFile()` memblokir path traversal dan symlink (`lstat` + `realpath`).
   - Batas **512 MB/file**, **16 MB/file `.ass`**, dan **2 GB/workspace temp**.
3. **Optimistic Lease Locking & Stale-Lease Recovery:**
   - Klaim atomik compare-and-swap pada `public.production_jobs` (`status`, `updated_at`) dengan `worker_id`, `lease_token`, `lease_expires_at`, dan `heartbeat_at`.
   - Mencegah dua proses worker mengerjakan job yang sama.
   - Otomatis mengambil alih job `processing` yang lease-nya kedaluwarsa (`lease_expires_at <= now()`).
4. **Heartbeat & Progress:** Memperbarui `progress` & memperpanjang `lease_expires_at` selama unduhan, encoding, dan unggahan.
5. **Bounded Exponential Retry:** Error retryable (`FFMPEG_FAILED`, `LEASE_LOST`) dijadwalkan ulang ke status `retrying` (`15s`, `30s`, `60s`, ..., maks `1800s`) sampai `max_attempts`, lalu `failed`.
6. **Temp Cleanup Dijamin:** Direktori kerja sementara selalu dihapus dalam blok `finally` (baik sukses maupun gagal).
7. **Secret Sanitization:** Token `Bearer`, `sk_...`, `sb_secret_...`, dan JWT otomatis disensor sebelum ditulis ke log atau database.

---

## 4. Spesifikasi Output FFmpeg Resmi

- **Frame Rate:** `24 FPS` (`fps=24`, `-r 24`).
- **Resolusi & Aspect Ratio (Honest Downscale, Tanpa Stretching):**
  - `2K → 1080p` (`1920x1080` untuk `16:9`, `1080x1920` untuk `9:16`) via `scale=...:flags=lanczos:force_original_aspect_ratio=decrease` + `pad=...:color=#090A0F`.
  - `768P → 720p` (`1280x720` untuk `16:9`, `720x1280` untuk `9:16`).
- **Subtitle:** Optional anime `.ass` burn-in (`ass='...'`).
- **Audio Normalization:** EBU R128 `-14 LUFS` (`loudnorm=I=-14:TP=-1.5:LRA=7,aresample=48000`), stereo AAC `192k`.
- **Branding Resmi:**
  - Watermark sudut persisten `ShaaProduction`.
  - Teks tengah `ShaaProduction` pada **2–5 detik terakhir** sebelum video berakhir (`enable='between(t,...)'`).
  - **Tanpa end card terpisah.**
- **Integritas:** Checksum `SHA-256` dihitung sebelum unggah ke private bucket `exports` dan disimpan di `public.video_assets.sha256_checksum`.

---

## 5. Catatan Arsip Opsional (Tidak Digunakan)

Folder `worker/` (`Dockerfile`, `package.json`, `railway.json`, `vercel-daemon.example.json`) serta `docs/CLOUD_FFMPEG_WORKER.md` disimpan hanya sebagai referensi opsional dan **tidak diaktifkan maupun digunakan** pada arsitektur aktif **Local Manual FFmpeg Worker**. Tidak ada layanan Cloud Worker berbayar yang dikonfigurasi.
