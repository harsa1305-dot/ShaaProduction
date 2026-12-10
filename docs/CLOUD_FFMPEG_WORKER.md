# [OPSIONAL / TIDAK DIGUNAKAN] Referensi Cloud FFmpeg Worker

> **KEPUTUSAN ARSITEKTUR OWNER (AKTIF):** SHAA Productions **TIDAK menggunakan Railway, Render, Vercel Daemons, VPS, atau Cloud Worker berbayar apa pun**.  
> Arsitektur rendering resmi yang aktif adalah **LOCAL MANUAL FFmpeg WORKER** — dijalankan secara manual oleh owner di terminal Windows lokal melalui **`npm run worker:ffmpeg:poll`** (**\$0.00/bulan**).  
> Dokumen ini serta seluruh file di folder `worker/` (`Dockerfile`, `package.json`, `railway.json`, `vercel-daemon.example.json`) dan `.dockerignore` **bersifat OPSIONAL & TIDAK DIGUNAKAN** (hanya disimpan sebagai arsip referensi dan tidak memiliki dependensi ke aplikasi Next.js maupun Vercel Production). Untuk panduan operasional aktif, lihat `docs/FFMPEG_WORKER_SETUP.md`.

---

# SHAA Productions — Arsip Referensi Cloud FFmpeg Worker (Tidak Aktif)

Panduan arsitektur, pemilihan platform cloud, estimasi biaya bulanan, konfigurasi environment variables, dan prosedur pengujian sintetis (`$0.00 / Rp 0`) untuk menjalankan `scripts/ffmpeg-worker.mjs` secara otomatis 24/7 tanpa bergantung pada laptop Windows owner.

---

## 1. Arsitektur Target (Incremental — Tanpa Merombak Sistem Existing)

```text
Owner Browser (Production Room UI + Auto-Sync 5 dtk)
       │
       ▼ HTTPS (Owner-Only Auth + RLS)
Vercel Next.js Production (Control Plane — https://shaa-productions.vercel.app)
  • POST /api/production/assemble  → enqueue `video_assembly`
  • POST /api/production/teaser    → enqueue `teaser_assembly`
  • GET  /api/production/snapshot  → auto-poll progress & finalVideoAsset
  • GET  /api/production/assets/[id]/url → short-lived private Signed URL (5 mnt)
       │
       ▼ Server-Only `service_role`
Supabase (Database + Persistent Queue `production_jobs` + Private Storage)
  • Buckets: `clips`, `audio`, `subtitles` (input) → `exports` (output MP4)
       ▲
       │ Outbound HTTPS Poll every 10s (NO inbound port required!)
Cloud FFmpeg 9.1 Worker (1 Instance — Railway Persistent Service)
  • `worker/Dockerfile` (`mwader/static-ffmpeg:9.1` + Node 22 + DejaVu fonts)
  • CAS Lease Locking + Heartbeat + Stale-Lease Recovery + Fast SIGTERM Release
  • Multi-track `-filter_complex` (VO + BGM + SFX + `-14 LUFS`) + `.ass` + 2× `ShaaProduction`
  • Zero paid AI API keys, zero paid API calls ($0.00)
```

---

## 2. Perbandingan Platform Cloud & Pilihan Terbaik

| Kriteria | **Railway Persistent Service (PILIHAN TERBAIK)** | **Vercel Daemons (Public Beta)** | **Render Background Worker** |
|---|---|---|---|
| **Status Layanan** | GA / Stabil | Public Beta (Production-only, tanpa Preview) | GA / Stabil |
| **FFmpeg 9.1 + Font Linux (`worker/Dockerfile`)** | Ya (`linux/amd64` Docker native) | Ya (`linux/amd64` Docker native) | Ya (`linux/amd64` Docker native) |
| **RAM Tersedia untuk FFmpeg 1080p** | **Burst hingga 8 GB RAM / 8 vCPU** (tanpa OOM!) | Hobby: maks 2 GiB; Pro: hingga 8 GiB | Starter: 512 MB (**OOM pada 1080p!**); Standard: 2 GB |
| **Model Tagihan Idle 24/7** | **Actual usage** (~65 MB RAM idle = **~\$0.69/bln** masuk kredit \$5) | **Provisioned Memory 24/7** (2 GiB = 1.460 GB-jam/bln) | **Flat-rate** per tier instance |
| **Kompatibilitas Hobby / Low-Cost** | **Bekerja penuh 24/7 di Hobby (\$5/bln flat)** | **GAGAL 24/7 di Hobby** (kuota 420 GB-jam habis dalam ~9 hari, worker berhenti!) | Tidak ada Free tier; aman mulai Standard (\$25/bln) |
| **Estimasi Total Bulanan (1 Instance Always-On + 30 Episode 1080p)** | **\$5.00 / bulan** (~Rp 92.000/bln; actual usage ~\$1.06 tertutup kredit \$5) | **\$31.60–\$32.23 / bulan** di Vercel Pro (\$20 seat + ~\$12 overage 2 GiB) | **\$25.00 / bulan** (Standard 1 vCPU / 2 GB RAM) |
| **Ephemeral Disk & Networking** | Ephemeral disk luas + outbound HTTPS ke Supabase | Ephemeral disk + outbound HTTPS (no inbound traffic) | Ephemeral disk + outbound HTTPS |

### Keputusan Arsitektur
- **Pilihan Utama:** **Railway Persistent Service (Hobby Plan — \$5.00/bulan, 1 replica)** menggunakan `worker/Dockerfile` dan `worker/railway.json`.
  - Menghindari risiko OOM 1080p (burst hingga 8 GB RAM / 8 vCPU), namun tetap sangat hemat saat idle 95–99% waktu karena hanya menagih RAM aktual Node.js (~45–70 MB) dan 100% tertutup kredit \$5/bulan.
- **Portabilitas Penuh:** `worker/Dockerfile` yang sama 100% kompatibel dengan **Vercel Daemons** (`worker/vercel-daemon.example.json`) apabila suatu saat owner berlangganan Vercel Pro dan ingin menyatukan dashboard, maupun **Render Standard** / VPS Docker.

---

## 3. Environment Variables Cloud Worker (Server-Side Only)

Tambahkan variabel berikut **hanya di panel Secrets/Variables service Cloud Worker** (JANGAN pernah menaruhnya di browser, `NEXT_PUBLIC_*`, atau di dalam image Docker):

| Variabel | Wajib | Nilai / Catatan |
|---|---|---|
| `SUPABASE_URL` | **WAJIB** | URL proyek Supabase (`https://<ref>.supabase.co`) |
| `SUPABASE_SECRET_KEY` | **WAJIB** | Supabase server-only `service_role` / secret key (`sb_secret_...`) |
| `WORKER_ID` | Opsional | Default otomatis `shaa-worker-<hostname>-<pid>` (mis. `shaa-cloud-worker-01`) |
| `WORKER_POLL_SECONDS` | Opsional | Default `10` (rentang `2..300`) |
| `WORKER_LEASE_SECONDS` | Opsional | Default `300` (5 menit; diperpanjang otomatis lewat heartbeat tiap `100s`) |
| `WORKER_SHUTDOWN_GRACE_SEC` | Opsional | Default `25` (melepas lease dengan cepat sebelum SIGKILL 30s saat restart/redeploy) |
| `WORKER_HEALTH_PORT` | Opsional | Default `8080` di `worker/Dockerfile` (bind ketat `127.0.0.1` saja) |
| `FFMPEG_PATH` | Otomatis di Docker | `/usr/local/bin/ffmpeg` (FFmpeg 9.1 static) |
| `FFMPEG_FONT_FILE` | Otomatis di Docker | `/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf` |
| `WORKER_TEMP_DIR` | Otomatis di Docker | `/tmp/shaa-ffmpeg-worker` (selalu dibersihkan di blok `finally`) |

> **Keamanan Kredensial:** JANGAN menambahkan `DEEPSEEK_API_KEY`, `MINIMAX_API_KEY`, atau `KIOS_ID_API_KEY` ke Cloud FFmpeg Worker. Worker ini secara struktural tidak membutuhkan akses API berbayar apa pun.

---

## 4. Prosedur Pengujian Media Sintetis Tanpa Biaya AI (\$0.00 / Rp 0)

### Tahap A — Uji Lokal / Container Tanpa Menyentuh Supabase
1. Verifikasi runtime worker & filtergraph in-memory (`\$0.00`):
   ```bash
   npm run worker:ffmpeg:test
   ```
2. Verifikasi seluruh suite otomatis termasuk 4 skenario nyata FFmpeg 9.1 + `ffprobe` + `volumedetect` (`\$0.00`):
   ```bash
   npx vitest run tests/phase8-ffmpeg-worker-assembly.test.ts
   ```
3. (Jika Docker Desktop tersedia lokal) Bangun & uji image `worker/Dockerfile` secara terisolasi:
   ```bash
   docker build -f worker/Dockerfile -t shaa-ffmpeg-worker:test .
   docker run --rm shaa-ffmpeg-worker:test node scripts/ffmpeg-worker.mjs --mock-self-test
   docker run --rm shaa-ffmpeg-worker:test ffmpeg -version
   ```

### Tahap B — Uji End-to-End Cloud Worker Menggunakan Klip Sintetis (`\$0.00` AI Cost — Setelah Owner Menyetujui Deploy Railway)
1. Deploy `worker/Dockerfile` di Railway (1 replica, `worker/railway.json`) dengan `SUPABASE_URL` dan `SUPABASE_SECRET_KEY`.
2. Pastikan log startup Railway mencetak:
   - `FFmpeg binary  : READY (/usr/local/bin/ffmpeg -> ffmpeg version 9.1...)`
   - `Drawtext font  : READY (/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf)`
   - `Supabase queue : CONFIGURED (service_role server-only)`
   - `Local liveness endpoint listening on http://127.0.0.1:8080/health`
   - `Polling every 10s (lease=300s, concurrency=1, grace=25s)`
3. Buat 2 klip MP4 sintetis 3 detik (`ffmpeg -f lavfi ...`) + 1 voice/BGM sintetis (`\$0.00`) lalu unggah ke private Storage (`clips/<owner_id>/synthetic-test/...` & `audio/<owner_id>/synthetic-test/...`), buat 1 job uji `video_assembly` berstatus `queued` (atau lewat proyek sandbox owner), lalu:
   - Amati log Cloud Worker mengklaim job secara otomatis dalam ≤10 detik, memperbarui progress `15% → 40% → 80% → 100%`, mengunggah MP4 final ke private bucket `exports`, dan membersihkan `/tmp/shaa-ffmpeg-worker/<job>`.
   - Amati Production Room UI otomatis memperbarui status tiap 5 detik (tanpa refresh halaman) hingga pemutar video Stage 7 aktif dengan signed URL privat.
   - Uji restart recovery: kirim restart/redeploy pada service Railway di tengah render sintetis → pastikan `SIGTERM` memicu rilis lease cepat (`WORKER_RESTARTED` → `retrying` segera) dan container baru menyelesaikan job hingga `completed` tanpa duplikasi asset.
   - Hapus data sintetis uji setelah verifikasi selesai.
