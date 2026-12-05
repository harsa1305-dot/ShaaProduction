# SHAA Productions — Phase 2 Technical AI Integration Documentation

Dokumen ini mencatat seluruh endpoint, model ID, parameter, skema error/retry, formula biaya, serta keterbatasan jujur integrasi AI yang **benar-benar diverifikasi** pada **SHAA Productions**.

---

## 1. Environment Variables (Tepat 7 Variabel — Bagian 4)

Aplikasi menggunakan tepat 7 nama environment variables (tanpa variabel Base URL tambahan dan tanpa `NEXT_PUBLIC_*`):

```env
SUPABASE_URL=
SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-v4.1-flash-1017
MINIMAX_API_KEY=
MINIMAX_MODEL=MiniMax-H3
```

Seluruh kredensial hanya dibaca di server (`src/lib/env.ts`), tidak pernah dikirim ke browser, tidak pernah disisipkan ke prompt, dan otomatis disensor via `sanitizeSecrets()` pada semua error & log (`provider_logs`).

---

## 2. AI Brain — DeepSeek V4.1 Flash-1017 via Sumopod

- **Adapter:** `src/lib/providers/sumopod-deepseek.ts`
- **Hardcoded Official Base URL:** `https://ai.sumopod.com/v1` (OpenAI-compatible LiteLLM gateway)
- **Autentikasi:** `Authorization: Bearer <DEEPSEEK_API_KEY>`
- **Endpoint Terverifikasi:**
  - `GET https://ai.sumopod.com/v1/models` — Verifikasi katalog & model ID gratis (`$0.00`).
  - `POST https://ai.sumopod.com/v1/chat/completions` — Generasi cerita, dialog, riset terstruktur, dan arahan produksi (`response_format: { type: "json_object" }` + validasi Zod).
- **Model ID Terverifikasi Live (`GET /v1/models`):** **`deepseek-v4.1-flash-1017`** *(terverifikasi langsung dari katalog live Sumopod yang mengembalikan `['deepseek-v4-flash', 'deepseek-v4.1-flash-1017']`; string `deepseek-flash` bukan ID valid di Sumopod sehingga sesuai Bagian 4 #8 aplikasi menggunakan `deepseek-v4.1-flash-1017`)*.
- **Efisiensi Token & Caching (Bagian 8):**
  - `buildStudioSystemPrefix()` menempatkan konstitusi studio dan spesifikasi maskot resmi (Neoz, Vara, Yuji) sebagai prefix statis agar KV/prefix cache hit maksimal.
  - `compactSeriesContinuity()` meringkas kesinambungan episode sebelumnya secara terstruktur tanpa mengirim ulang transkrip mentah seluruh serial.

---

## 3. AI Video & Image — MiniMax H3 via KiosAPI

- **Adapter:** `src/lib/providers/kiosapi-minimax.ts`
- **Hardcoded Official Base URL:** `https://kiosapi.com/v1`
- **Autentikasi:** `Authorization: Bearer <MINIMAX_API_KEY>`
- **Token Group Terverifikasi Live (`kiosapi.com/api/pricing`):** **`Video`** (WAJIB!).
  - *Temuan Penting Verifikasi Live:* Katalog live `kiosapi.com/api/pricing` menunjukkan bahwa `auto_groups` KiosAPI saat ini hanya mencakup grup LLM teks (`China-Models`, `DeepSeek`, `Codex-*`, `Claude-*`, `Grok`, `Gemini-Ultra`, dll.) dan **tidak mencakup `Video` maupun `Image`**, sementara grup `default` memiliki **0 model aktif**.
  - Oleh karena itu, **`MINIMAX_API_KEY` wajib dibuat pada Token Group `Video`** di KiosAPI Dashboard (`Console → Tokens`) agar `MiniMax-H3` dapat diakses.
  - Adapter `/v1/images/generations` tetap disiapkan untuk kompatibilitas jika KiosAPI mengaktifkan akses lintas grup di masa depan, atau jika pemilik nanti menyetujui unggahan manual / token khusus grup `Image`.
- **Model ID Resmi Terverifikasi:** `MiniMax-H3` *(case-sensitive, dari `docs.kiosapi.com` & `kiosapi.com/api/pricing`)*.
- **Endpoint Video Asinkron Resmi Terverifikasi:**
  1. `POST https://kiosapi.com/v1/videos` — Submit task asinkron (mengembalikan `id`, `status: "queued"`, `progress: 0`).
  2. `GET https://kiosapi.com/v1/videos/{id}` — Polling status (`queued` → `in_progress` → `completed` / `failed`).
  3. `GET https://kiosapi.com/v1/videos/{id}/content` — Unduh biner `video/mp4` (`Accept-Ranges: bytes`).
  4. `POST https://kiosapi.com/v1/images/generations` — Pembuatan gambar referensi karakter & thumbnail (grup `auto`/`Image`).
  5. `GET https://kiosapi.com/v1/models` — Verifikasi koneksi & ketersediaan model gratis (`$0.00`).

### Aturan Ketat Payload `MiniMax-H3` yang Ditegakkan di Kode
1. **Durasi (`seconds`):** `4` – `15` detik per klip (default `5`).
2. **Resolusi Native (`resolution`):** Hanya **`480P`**, **`768P`**, atau **`2K`** (24 FPS native).
   - Untuk standar ekspor utama **`1080p`**: generate native **`2K`** lalu downscale ke `1080p` @ 24 FPS via FFmpeg.
   - Untuk ekspor **`720p`**: generate native **`768P`** lalu downscale ke `720p` @ 24 FPS via FFmpeg.
   - Mode hemat `768P → 1080p` diberi label jujur sebagai upscaled (bukan native 1080p).
3. **Larangan Mencampur Mode Input:** KiosAPI mewajibkan satu mode per request (`input_reference` first-frame **ATAU** `images` hingga 9 URL referensi visual — tidak boleh keduanya bersamaan). Adapter memblokir pelanggaran sebelum request dikirim.
4. **Reference Video Tidak Didukung pada `MiniMax-H3` di KiosAPI:** Parameter `video_url`/`videos` ditolak secara eksplisit pada validator adapter agar tidak terjadi kegagalan upstream.
5. **Billing & Refund Otomatis:** KiosAPI mereservasi biaya `seconds × tarif resolusi` saat submit dan otomatis mengembalikan kuota jika status berakhir `failed`.

### Tarif Resmi Terverifikasi (`src/lib/providers/cost-calculator.ts`)
| Kategori | Model / Resolusi | Tarif Resmi Terverifikasi (USD) |
| :--- | :--- | :--- |
| Video (`MiniMax-H3`) | `480P` | `$0.0456 / detik` |
| Video (`MiniMax-H3`) | `768P` | `$0.0960 / detik` |
| Video (`MiniMax-H3`) | `2K` | `$0.1560 / detik` |
| Image (Token Group `auto`) | `gpt-image-2` / `2.5` / `2.6` | `$0.0080 / gambar` |
| Image (Token Group `auto`) | `doubao-seedream-5-0-flash` | `$0.0500 / gambar` |
| Image (Token Group `auto`) | `gemini-3.1-flash-image` | `$0.0600 / gambar` |

---

## 4. Strategi Audio Modular & Keterbatasan Jujur

- **Adapter:** `src/lib/providers/audio-adapter.ts`
- **Mode Aktif (Disetujui Pemilik):** **MiniMax-H3 Native Audio (`generate_audio: true`)** + post-processing **FFmpeg lokal modular** (`loudnorm=I=-14:TP=-1.5:LRA=7`, `48 kHz`, crossfade antar-klip `0.18s`).
- **Keterbatasan Terverifikasi:**
  - KiosAPI tidak menyediakan endpoint terpisah untuk MiniMax Speech (`t2a_v2`), Voice Cloning, MiniMax Music, maupun SFX.
  - MiniMax official Music API ditutup untuk akun baru per 20 Agustus 2026.
  - `NativeOnlyAudioAdapter` secara jujur melempar `UNSUPPORTED_CAPABILITY` jika dipanggil sebagai TTS terpisah (tanpa endpoint palsu), sementara interface `DedicatedAudioProvider` tetap modular jika suatu saat pemilik menyetujui penambahan provider suara/musik khusus.

---

## 5. Error Handling & Bounded Retry Policy

- **Error Taxonomy (`src/lib/providers/errors.ts`):** `CONFIG_ERROR`, `AUTH_ERROR`, `TOKEN_GROUP_MISMATCH`, `MODEL_NOT_FOUND`, `VALIDATION_ERROR`, `RATE_LIMITED`, `INSUFFICIENT_BALANCE`, `UPSTREAM_UNAVAILABLE`, `TIMEOUT`, `TASK_NOT_READY`, `TASK_FAILED`, `NETWORK_ERROR`, `UNSUPPORTED_CAPABILITY`.
- **Retry Policy (`src/lib/providers/retry.ts`):** Exponential backoff terbatas (`maxAttempts` maksimal `6`, default `3` untuk read/LLM dan `2` untuk submit video demi menekan risiko duplicate billing), mendukung jitter dan header `Retry-After`, serta langsung berhenti pada error non-retryable (`400`, `401`, `402`, `403`, `404`).
