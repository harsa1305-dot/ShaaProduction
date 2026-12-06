# Panduan Instalasi & Menjalankan Local Modular FFmpeg Worker (SHAA Productions)

Rendering video anime panjang (`24 FPS`, downscale `2K → 1080p` / `768P → 720p`, burn-in subtitle `.ass`, normalisasi audio `-14 LUFS`, watermark & teks akhir `ShaaProduction`) dijalankan di **worker lokal modular** — **bukan** di Vercel Serverless Function agar tidak pernah terkena timeout HTTP.

## 1. Instalasi FFmpeg di Windows (Manual)

### Opsi A — Menggunakan `winget` (Direkomendasikan)
Buka PowerShell sebagai user biasa lalu jalankan:

```powershell
winget install Gyan.FFmpeg
```

Tutup dan buka kembali terminal PowerShell, lalu verifikasi:

```powershell
ffmpeg -version
ffprobe -version
```

### Opsi B — Instalasi ZIP Manual
1. Unduh build resmi Windows (`ffmpeg-release-essentials.zip`) dari https://www.gyan.dev/ffmpeg/builds/.
2. Ekstrak ke `C:\ffmpeg\`.
3. Tambahkan `C:\ffmpeg\bin` ke **Environment Variables → Path** (User atau System).
4. Buka terminal baru dan verifikasi dengan `ffmpeg -version`.

## 2. Cek Kesiapan Worker (`$0.00 / Rp 0`)

```powershell
npm run worker:ffmpeg
```

Atau:

```powershell
node scripts/ffmpeg-worker.mjs --check
```

## 3. Spesifikasi Output & Keamanan Worker

- **Arsitektur modular:** Interface `MediaAssembler` ([src/lib/worker/types.ts](../src/lib/worker/types.ts)) terpisah penuh dari `LocalFfmpegAssembler` ([src/lib/worker/ffmpeg-assembler.ts](../src/lib/worker/ffmpeg-assembler.ts)) dan `ProductionWorkerRunner` ([src/lib/worker/worker-runner.ts](../src/lib/worker/worker-runner.ts)), sehingga siap dipindahkan ke **Docker** atau **VPS** tanpa mengubah `ProductionOrchestrator`.
- **Eksekusi aman:** Seluruh panggilan FFmpeg memakai `child_process.execFile(..., { shell: false })`, path validation ketat (blokir `..`, symlink, null byte), batas file input `512 MB`, batas temp dir `2 GB`, concurrency default `1` (maks `2`), dan pembersihan otomatis folder temporary di blok `finally`.
- **Lease/Locking:** Setiap job `video_assembly` / `teaser_assembly` diklaim memakai `worker_id`, `lease_token`, dan `lease_expires_at` agar tidak dikerjakan dua worker bersamaan.
- **Branding otomatis:**
  - Watermark sudut `ShaaProduction` selama video berjalan.
  - Teks tengah `ShaaProduction` selama 2–5 detik menjelang akhir video (**tanpa** end card terpisah).
- **Resolusi jujur:**
  - `2K → 1080p` (`1920x1080` untuk `16:9` atau `1080x1920` untuk `9:16`) @ `24 FPS`.
  - `768P → 720p` (`1280x720` untuk `16:9` atau `720x1280` untuk `9:16`) @ `24 FPS`.
  - Selalu memakai `force_original_aspect_ratio=decrease` + `pad` `#090A0F` agar karakter tidak pernah tertarik/gepeng.
- **Audio:** Normalisasi EBU R128 `-14 LUFS`, true peak `-1.5 dBTP`, LRA `7 LU`, `48 kHz`, stereo AAC `192 kbps`.
- **Storage:** File MP4 final diunggah ke bucket privat Supabase Storage `exports` (tidak pernah disimpan sebagai blob di PostgreSQL) dan diputar/diunduh melalui signed URL berjangka pendek.
