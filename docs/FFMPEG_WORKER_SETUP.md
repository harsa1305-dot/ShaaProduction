# SHAA Productions — Local Modular FFmpeg Worker Setup (Phase 4)

Worker assembly video SHAA Productions berjalan **terpisah** dari Vercel Serverless Functions (di komputer lokal owner, Docker container, atau VPS khusus) agar tidak terbentur batas memori/timeout serverless dan tetap `$0.00 / Rp 0` untuk rendering lokal.

> **Penting:** Worker ini **tidak pernah** memanggil API berbayar (KiosAPI.com, Kiosapi.id, atau DeepSeek). Worker hanya mengunduh klip/subtitle `.ass` dari private Supabase Storage (`clips`, `subtitles`), merakit video melalui binary `ffmpeg` lokal, lalu mengunggah hasil akhir `.mp4` ke private bucket `exports`.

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
| `npm run worker:ffmpeg` | `--check` | Preflight binary `ffmpeg` & env Supabase | Tidak | `$0.00` |
| `npm run worker:ffmpeg:test` | `--mock-self-test` | Self-test runtime in-memory (lease lock, stale-lease recovery, filtergraph, retry, temp cleanup) | Tidak (`realFfmpegExecuted: false`) | `$0.00` |
| `npm run worker:ffmpeg:once` | `--once` | Klaim & proses maksimal 1 job `video_assembly` / `teaser_assembly` | **Ya** | `$0.00` |
| `npm run worker:ffmpeg:poll` | `--poll=10` | Loop polling tiap 10 detik + heartbeat + graceful `SIGINT`/`SIGTERM` | **Ya** | `$0.00` |

Opsi tambahan:

```powershell
node scripts/ffmpeg-worker.mjs --poll=15 --worker-id=studio-pc-01 --lease-sec=300 --temp-dir=C:\Temp\shaa-worker
```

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

## 5. Portabilitas Docker / VPS Masa Depan

Worker ini tidak bergantung pada Windows maupun Next.js build output. Contoh Dockerfile minimal:

```dockerfile
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/ffmpeg-worker.mjs ./scripts/ffmpeg-worker.mjs
ENV NODE_ENV=production
CMD ["node", "scripts/ffmpeg-worker.mjs", "--poll=10"]
```

Jalankan dengan environment server-only `SUPABASE_URL` dan `SUPABASE_SECRET_KEY` (jangan pernah embed secret ke dalam image).
