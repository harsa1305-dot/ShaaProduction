import type { UiLanguage } from "./types";

export interface StudioDictionary {
  brand: {
    name: string;
    videoMark: string;
    tagline: string;
    subtitle: string;
  };
  nav: {
    dashboard: string;
    create: string;
    review: string;
    production: string;
    usage: string;
    settings: string;
    logout: string;
    studioPrivateBadge: string;
  };
  login: {
    title: string;
    subtitle: string;
    emailLabel: string;
    emailPlaceholder: string;
    passwordLabel: string;
    passwordPlaceholder: string;
    submit: string;
    submitting: string;
    privateNotice: string;
    supabaseMissingTitle: string;
    supabaseMissingBody: string;
    invalidCredentials: string;
    ownerMismatch: string;
    bootstrapFailed: string;
    languageToggleLabel: string;
  };
  common: {
    ready: string;
    attention: string;
    missing: string;
    locked: string;
    unlocked: string;
    save: string;
    saving: string;
    saved: string;
    upload: string;
    phase1Active: string;
    upcomingPhase: string;
    active: string;
    none: string;
  };
  dashboard: {
    welcomeTitle: string;
    welcomeSubtitle: string;
    ctaCreate: string;
    ctaSettings: string;
    stats: {
      activeSeries: string;
      activeProjects: string;
      mascotsLocked: string;
      systemReadiness: string;
    };
    pipelineTitle: string;
    pipelineSubtitle: string;
    stages: {
      s1: string;
      s2: string;
      s3: string;
      s4: string;
      s5: string;
      s6: string;
      s7: string;
    };
    mascotsTitle: string;
    mascotsSubtitle: string;
    readinessTitle: string;
    readinessDbReady: string;
    readinessDbPending: string;
    readinessStorageReady: string;
    readinessStoragePending: string;
    migrationHint: string;
  };
  create: {
    title: string;
    subtitle: string;
    phaseNoticeTitle: string;
    phaseNoticeBody: string;
    specChecklistTitle: string;
    specs: string[];
  };
  review: {
    title: string;
    subtitle: string;
    phaseNoticeTitle: string;
    phaseNoticeBody: string;
    gatesTitle: string;
    gates: {
      approval1Title: string;
      approval1Desc: string;
      characterTitle: string;
      characterDesc: string;
    };
  };
  production: {
    title: string;
    subtitle: string;
    phaseNoticeTitle: string;
    phaseNoticeBody: string;
    architectureTitle: string;
    architectureItems: string[];
  };
  usage: {
    title: string;
    subtitle: string;
    phaseNoticeTitle: string;
    phaseNoticeBody: string;
    cards: {
      videoCost: string;
      voiceCost: string;
      musicCost: string;
      sfxCost: string;
      processingCost: string;
      totalCost: string;
    };
    verifiedRatesTitle: string;
    verifiedRatesNote: string;
  };
  settings: {
    title: string;
    subtitle: string;
    uiLanguageTitle: string;
    uiLanguageDesc: string;
    uiLanguageDecoupledNote: string;
    studioDefaultsTitle: string;
    studioDefaultsDesc: string;
    defaultVideoLang: string;
    defaultResolution: string;
    defaultAspectRatio: string;
    defaultPresenter: string;
    renderWorkerMode: string;
    workerLocal: string;
    workerCloud: string;
    configTitle: string;
    configDesc: string;
    endpointsNote: string;
    dbHealthTitle: string;
    mascotsTitle: string;
    mascotsDesc: string;
    uploadRefLabel: string;
    uploadRefButton: string;
    noRefYet: string;
    refLockedBadge: string;
    ownerAccountTitle: string;
    ownerAccountDesc: string;
    languageIndonesian: string;
    languageEnglish: string;
  };
}

export const DICTIONARIES: Record<UiLanguage, StudioDictionary> = {
  id: {
    brand: {
      name: "SHAA Productions",
      videoMark: "ShaaProduction",
      tagline: "Ideas into Extraordinary Stories.",
      subtitle: "Private AI Anime Production Studio",
    },
    nav: {
      dashboard: "Dashboard",
      create: "Create New Anime",
      review: "Creative Review",
      production: "Production Room",
      usage: "Usage & Cost",
      settings: "Settings",
      logout: "Keluar",
      studioPrivateBadge: "Studio Pribadi · Pemilik Tunggal",
    },
    login: {
      title: "Masuk ke Studio",
      subtitle: "Akses pribadi khusus pemilik SHAA Productions.",
      emailLabel: "Username atau Email Pemilik Studio",
      emailPlaceholder: "ShaaProduction",
      passwordLabel: "Kata Sandi",
      passwordPlaceholder: "Masukkan kata sandi akun Supabase Anda",
      submit: "Masuk ke Studio",
      submitting: "Memverifikasi sesi...",
      privateNotice:
        "Pendaftaran publik dinonaktifkan. Akun pemilik dikelola langsung melalui Supabase Authentication.",
      supabaseMissingTitle: "Konfigurasi Supabase Belum Lengkap",
      supabaseMissingBody:
        "Pastikan SUPABASE_URL dan SUPABASE_PUBLISHABLE_KEY terisi dengan benar pada .env.local sebelum masuk.",
      invalidCredentials: "Username, email, atau kata sandi tidak valid. Periksa kembali kredensial akun pemilik Anda.",
      ownerMismatch: "Akses ditolak: akun ini bukan pemilik terdaftar studio pribadi ini.",
      bootstrapFailed:
        "Verifikasi profil pemilik gagal karena gangguan database. Akses ditolak demi keamanan.",
      languageToggleLabel: "Bahasa Antarmuka",
    },
    common: {
      ready: "Siap",
      attention: "Perlu Tindakan",
      missing: "Belum Diisi",
      locked: "Terkunci",
      unlocked: "Belum Dikunci",
      save: "Simpan Pengaturan",
      saving: "Menyimpan...",
      saved: "Tersimpan",
      upload: "Unggah & Kunci Referensi",
      phase1Active: "Fondasi Phase 1 Aktif",
      upcomingPhase: "Aktif di Fase Berikutnya",
      active: "Aktif",
      none: "Belum Ada",
    },
    dashboard: {
      welcomeTitle: "Command Center Studio Anime AI",
      welcomeSubtitle:
        "Ubah ide sederhana menjadi serial anime 24 FPS berkualitas tinggi untuk YouTube, YouTube Shorts, dan TikTok.",
      ctaCreate: "Buat Anime Baru",
      ctaSettings: "Cek Konfigurasi & Maskot",
      stats: {
        activeSeries: "Serial Aktif",
        activeProjects: "Proyek Berjalan",
        mascotsLocked: "Referensi Maskot Terkunci",
        systemReadiness: "Kesiapan Sistem",
      },
      pipelineTitle: "Alur Produksi 7 Tahap",
      pipelineSubtitle:
        "Setiap produksi berbayar terkunci di balik persetujuan eksplisit dan pelacakan biaya transparan.",
      stages: {
        s1: "1. Create New Anime",
        s2: "2. AI Creative Dev",
        s3: "3. Approval 1",
        s4: "4. Production Plan",
        s5: "5. Approval 2",
        s6: "6. Production",
        s7: "7. Final Result",
      },
      mascotsTitle: "Maskot Resmi SHAA Productions",
      mascotsSubtitle:
        "Identitas visual dan kepribadian resmi Neoz, Vara, dan Yuji yang dijaga konsisten lintas serial.",
      readinessTitle: "Status Infrastruktur & Keamanan",
      readinessDbReady: "20 tabel Supabase PostgreSQL & RLS terverifikasi aktif.",
      readinessDbPending:
        "Migrasi SQL Phase 1 belum dijalankan pada database Supabase Anda.",
      readinessStorageReady: "6 private Storage buckets (mascots, references, clips, audio, subtitles, exports) siap.",
      readinessStoragePending: "Private Storage buckets belum terbentuk di proyek Supabase.",
      migrationHint:
        "Jalankan file supabase/migrations/20261206000001_phase1_foundation.sql di Supabase SQL Editor untuk mengaktifkan seluruh tabel, RLS, dan bucket penyimpanan.",
    },
    create: {
      title: "Create New Anime",
      subtitle: "Stage 1 — Tentukan ide, tipe konten, genre, format serial, presenter, dan target produksi.",
      phaseNoticeTitle: "Fondasi Route & Skema Database Siap (Aktif Penuh di Phase 3)",
      phaseNoticeBody:
        "Skema tabel series, projects, episodes, dan constraint serial aktif tunggal sudah selesai di Phase 1. Formulir kreatif interaktif yang terhubung ke DeepSeek V4.1 Flash akan diaktifkan setelah Phase 2 (Integrasi AI) selesai.",
      specChecklistTitle: "Spesifikasi Stage 1 yang Terkunci di Arsitektur",
      specs: [
        "Content Type: Entertainment (Fantasy, Comedy, Action, dll.) & Informational (Riset sumber terverifikasi terisolasi per proyek).",
        "Multi-Genre Selection dengan penggabungan alami & saran opsional AI.",
        "YouTube Series (~5m Entertainment / ~10m Informational) & TikTok Series (maksimal 5 episode, dirancang khusus short-form).",
        "Pilihan Presenter terkunci ke pilihan pemilik: Neoz, Vara, atau Yuji.",
        "Bahasa dialog video (ID/EN) terpisah penuh dari bahasa antarmuka website.",
        "Aspect Ratio 16:9 / 9:16, Resolusi 1080p / 720p, Ending Complete / Open.",
      ],
    },
    review: {
      title: "Creative Review",
      subtitle: "Stage 2–4 — Tinjau cerita, dialog, sumber riset, Character Bible, dan kunci desain karakter baru.",
      phaseNoticeTitle: "Gerbang Approval & Character Identity Lock Siap di Database (Aktif di Phase 3)",
      phaseNoticeBody:
        "Tabel scripts, research_sources, characters, character_references, voice_profiles, environments, dan approvals sudah terstruktur lengkap dengan RLS pemilik tunggal.",
      gatesTitle: "Dua Gerbang Kualitas Kreatif Sebelum Produksi",
      gates: {
        approval1Title: "Approval 1 — Konsep, Cerita, Dialog & Riset",
        approval1Desc:
          "Memeriksa judul, hook, alur konflik, plot twist, klimaks, ending, durasi, serta sumber riset terverifikasi khusus proyek.",
        characterTitle: "Persetujuan & Penguncian Desain Karakter Baru",
        characterDesc:
          "Karakter baru hanya berlaku pada serial terkait (tanpa Character Library global) dan wajib disetujui sebelum produksi video dimulai.",
      },
    },
    production: {
      title: "Production Room",
      subtitle: "Stage 5–7 — Persetujuan biaya produksi, monitor job asinkron MiniMax H3, dan pemutar hasil video final.",
      phaseNoticeTitle: "Pipeline Produksi & Local Modular FFmpeg Worker (Aktif di Phase 4)",
      phaseNoticeBody:
        "Tabel production_jobs (idempotency + retry), video_assets, audio_assets, dan subtitles sudah tersedia. Tidak ada panggilan API video berbayar yang dapat berjalan sebelum Anda menekan tombol 'Approve & Start Production' pada Stage 5.",
      architectureTitle: "Arsitektur Pipeline yang Telah Disepakati",
      architectureItems: [
        "Video Generation: MiniMax-H3 via KiosAPI (https://kiosapi.com/v1/videos, Token Group: auto) dengan native 480P/768P/2K & 4–15s per klip.",
        "Audio Strategy: MiniMax-H3 Native Audio (generate_audio: true) + FFmpeg smoothing, loudness normalization, dan crossfade modular.",
        "Assembly & Branding: Local modular FFmpeg render worker (siap dipindah ke cloud worker), 24 FPS, subtitle anime .ass, watermark sudut ShaaProduction, dan teks tengah ShaaProduction 2–5 detik sebelum akhir.",
        "Final Result: Video player langsung (Play, Pause, Replay, Download MP4) tanpa halaman riwayat video terpisah.",
      ],
    },
    usage: {
      title: "Usage & Cost",
      subtitle: "Transparansi penuh estimasi vs biaya aktual seluruh API dan proses produksi.",
      phaseNoticeTitle: "Ledger Biaya cost_records & provider_logs Aktif (Terisi Mulai Phase 2–4)",
      phaseNoticeBody:
        "Seluruh estimasi sebelum produksi, biaya aktual setelah produksi, dan refund otomatis KiosAPI akan dicatat secara terstruktur tanpa membatasi anggaran proyek secara otomatis.",
      cards: {
        videoCost: "Video Generation Cost",
        voiceCost: "Voice Generation Cost",
        musicCost: "Music Cost",
        sfxCost: "SFX Cost",
        processingCost: "Processing Cost",
        totalCost: "Total Cost",
      },
      verifiedRatesTitle: "Tarif Terverifikasi MiniMax-H3 di KiosAPI",
      verifiedRatesNote:
        "480P: $0.0456/detik · 768P: $0.096/detik · 2K (downscale ke 1080p): $0.156/detik. Kuota gagal direfund otomatis oleh KiosAPI.",
    },
    settings: {
      title: "Settings",
      subtitle: "Kelola bahasa antarmuka, preferensi studio, keamanan konfigurasi, kesehatan Supabase, dan referensi maskot resmi.",
      uiLanguageTitle: "Bahasa Antarmuka Website",
      uiLanguageDesc: "Pilih bahasa tampilan menu dan kontrol studio.",
      uiLanguageDecoupledNote:
        "Mengubah bahasa antarmuka TIDAK akan pernah mengubah bahasa dialog video pada proyek anime Anda.",
      studioDefaultsTitle: "Preferensi Default Studio",
      studioDefaultsDesc: "Nilai bawaan untuk proyek anime baru (tetap dapat diubah per proyek).",
      defaultVideoLang: "Bahasa Dialog Video Bawaan",
      defaultResolution: "Resolusi Ekspor Bawaan",
      defaultAspectRatio: "Rasio Aspek Bawaan",
      defaultPresenter: "Presenter Maskot Bawaan",
      renderWorkerMode: "Mode Render Worker FFmpeg",
      workerLocal: "Local Worker (Komputer Anda — Arsitektur Modular)",
      workerCloud: "Dedicated Cloud Render Worker (Siap Masa Depan)",
      configTitle: "Status Environment Variables & Endpoint Backend",
      configDesc:
        "Nilai rahasia tidak pernah dikirim ke browser atau ditampilkan di log. Base URL provider sudah dikunci di backend.",
      endpointsNote:
        "Endpoint terverifikasi di backend: Sumopod (https://ai.sumopod.com/v1), KiosAPI.com (https://kiosapi.com/v1), & Kiosapi.id (https://api.kiosapi.id/v1).",
      dbHealthTitle: "Kesehatan Supabase Database & Storage",
      mascotsTitle: "Referensi Visual Resmi Maskot (Neoz, Vara, Yuji)",
      mascotsDesc:
        "Unggah desain referensi resmi yang telah Anda setujui agar dikunci sebagai acuan utama Character Identity Lock.",
      uploadRefLabel: "Pilih gambar PNG/JPG/WebP (maks 10MB)",
      uploadRefButton: "Unggah & Kunci Referensi",
      noRefYet: "Belum ada gambar referensi terunggah",
      refLockedBadge: "Referensi Resmi Terkunci",
      ownerAccountTitle: "Keamanan Akun Pemilik Tunggal",
      ownerAccountDesc: "Sesi aktif dilindungi HttpOnly cookies, Next.js Proxy, dan Supabase Row Level Security.",
      languageIndonesian: "Bahasa Indonesia",
      languageEnglish: "English",
    },
  },
  en: {
    brand: {
      name: "SHAA Productions",
      videoMark: "ShaaProduction",
      tagline: "Ideas into Extraordinary Stories.",
      subtitle: "Private AI Anime Production Studio",
    },
    nav: {
      dashboard: "Dashboard",
      create: "Create New Anime",
      review: "Creative Review",
      production: "Production Room",
      usage: "Usage & Cost",
      settings: "Settings",
      logout: "Sign Out",
      studioPrivateBadge: "Private Studio · Single Owner",
    },
    login: {
      title: "Studio Sign In",
      subtitle: "Private owner-only access to SHAA Productions.",
      emailLabel: "Studio Owner Username or Email",
      emailPlaceholder: "ShaaProduction",
      passwordLabel: "Password",
      passwordPlaceholder: "Enter your Supabase Auth password",
      submit: "Enter Studio",
      submitting: "Verifying session...",
      privateNotice:
        "Public registration is disabled. Owner credentials are managed directly in Supabase Authentication.",
      supabaseMissingTitle: "Supabase Configuration Incomplete",
      supabaseMissingBody:
        "Ensure SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are set properly in .env.local before signing in.",
      invalidCredentials: "Invalid username, email, or password. Please verify your Supabase Auth credentials.",
      ownerMismatch: "Access denied: this account is not the registered single owner of this private studio.",
      bootstrapFailed:
        "Owner profile verification failed due to a database error. Access denied for security.",
      languageToggleLabel: "Interface Language",
    },
    common: {
      ready: "Ready",
      attention: "Needs Attention",
      missing: "Missing",
      locked: "Locked",
      unlocked: "Not Locked",
      save: "Save Settings",
      saving: "Saving...",
      saved: "Saved",
      upload: "Upload & Lock Reference",
      phase1Active: "Phase 1 Foundation Active",
      upcomingPhase: "Activates in Next Phase",
      active: "Active",
      none: "None Yet",
    },
    dashboard: {
      welcomeTitle: "AI Anime Studio Command Center",
      welcomeSubtitle:
        "Turn simple ideas into consistent 24 FPS TV-grade anime series for YouTube, YouTube Shorts, and TikTok.",
      ctaCreate: "Create New Anime",
      ctaSettings: "Check Setup & Mascots",
      stats: {
        activeSeries: "Active Series",
        activeProjects: "Active Projects",
        mascotsLocked: "Mascot Refs Locked",
        systemReadiness: "System Readiness",
      },
      pipelineTitle: "7-Stage Production Pipeline",
      pipelineSubtitle:
        "Every paid production step is locked behind explicit approval gates and full cost transparency.",
      stages: {
        s1: "1. Create New Anime",
        s2: "2. AI Creative Dev",
        s3: "3. Approval 1",
        s4: "4. Production Plan",
        s5: "5. Approval 2",
        s6: "6. Production",
        s7: "7. Final Result",
      },
      mascotsTitle: "Official SHAA Productions Mascots",
      mascotsSubtitle:
        "Canonical visual and personality identities of Neoz, Vara, and Yuji preserved across every series.",
      readinessTitle: "Infrastructure & Security Status",
      readinessDbReady: "All 20 Supabase PostgreSQL tables & RLS policies verified active.",
      readinessDbPending: "Phase 1 SQL migration has not been executed on your Supabase database yet.",
      readinessStorageReady: "All 6 private Storage buckets (mascots, references, clips, audio, subtitles, exports) ready.",
      readinessStoragePending: "Private Storage buckets have not been provisioned in Supabase yet.",
      migrationHint:
        "Run supabase/migrations/20261206000001_phase1_foundation.sql in your Supabase SQL Editor to activate all tables, RLS policies, and private buckets.",
    },
    create: {
      title: "Create New Anime",
      subtitle: "Stage 1 — Define idea, content type, genres, series structure, presenter, and export target.",
      phaseNoticeTitle: "Route & Database Schema Ready (Fully Interactive in Phase 3)",
      phaseNoticeBody:
        "The series, projects, episodes tables and single-active-series constraint are live in Phase 1. DeepSeek V4.1 Flash creative generation activates after Phase 2 AI integration.",
      specChecklistTitle: "Locked Stage 1 Specifications",
      specs: [
        "Content Type: Entertainment (Fantasy, Comedy, Action, etc.) & Informational (verified per-project isolated research).",
        "Multi-Genre Selection with natural AI blending & optional suggestions.",
        "YouTube Series (~5m Entertainment / ~10m Informational) & TikTok Series (max 5 episodes, built specifically for short-form).",
        "Presenter locked to owner's selection: Neoz, Vara, or Yuji.",
        "Video dialogue language (ID/EN) strictly independent from website UI language.",
        "Aspect Ratio 16:9 / 9:16, Resolution 1080p / 720p, Complete / Open Ending.",
      ],
    },
    review: {
      title: "Creative Review",
      subtitle: "Stages 2–4 — Review story, dialogue, research sources, Character Bible, and approve new character designs.",
      phaseNoticeTitle: "Approval Gates & Character Identity Lock Ready in DB (Activates in Phase 3)",
      phaseNoticeBody:
        "The scripts, research_sources, characters, character_references, voice_profiles, environments, and approvals tables are ready under strict single-owner RLS.",
      gatesTitle: "Two Creative Quality Gates Before Production",
      gates: {
        approval1Title: "Approval 1 — Concept, Story, Dialogue & Research",
        approval1Desc:
          "Inspect title, hook, conflict, plot twist, climax, ending, runtime estimate, and verified per-project research sources.",
        characterTitle: "New Character Design Approval & Lock",
        characterDesc:
          "New AI characters belong strictly to their series (no global Character Library) and must be approved before video generation starts.",
      },
    },
    production: {
      title: "Production Room",
      subtitle: "Stages 5–7 — Cost approval gate, async MiniMax H3 job orchestration, and built-in final video player.",
      phaseNoticeTitle: "Production Pipeline & Modular Local FFmpeg Worker (Activates in Phase 4)",
      phaseNoticeBody:
        "Persistent production_jobs (idempotency + bounded retry), video_assets, audio_assets, and subtitles schemas are ready. Zero paid video API calls can run before clicking 'Approve & Start Production'.",
      architectureTitle: "Confirmed Production Pipeline Architecture",
      architectureItems: [
        "Video Generation: MiniMax-H3 via KiosAPI (https://kiosapi.com/v1/videos, Token Group: auto) at native 480P/768P/2K & 4–15s clips.",
        "Audio Strategy: MiniMax-H3 Native Audio (generate_audio: true) + modular FFmpeg smoothing, loudness normalization, and crossfade.",
        "Assembly & Branding: Modular local FFmpeg render worker (cloud-worker ready), 24 FPS, anime .ass subtitles, corner watermark ShaaProduction, and centered ShaaProduction 2–5s before ending.",
        "Final Result: Built-in video player (Play, Pause, Replay, Download MP4) directly in the completion screen.",
      ],
    },
    usage: {
      title: "Usage & Cost",
      subtitle: "Complete transparency across estimated vs actual API and production costs.",
      phaseNoticeTitle: "Cost Ledger (cost_records & provider_logs) Ready (Populates in Phases 2–4)",
      phaseNoticeBody:
        "Every pre-production estimate, post-production actual charge, and KiosAPI failure refund is logged cleanly without artificial automatic budget caps.",
      cards: {
        videoCost: "Video Generation Cost",
        voiceCost: "Voice Generation Cost",
        musicCost: "Music Cost",
        sfxCost: "SFX Cost",
        processingCost: "Processing Cost",
        totalCost: "Total Cost",
      },
      verifiedRatesTitle: "Verified KiosAPI MiniMax-H3 Rates",
      verifiedRatesNote:
        "480P: $0.0456/sec · 768P: $0.096/sec · 2K (downscaled to 1080p): $0.156/sec. Failed tasks are automatically refunded by KiosAPI.",
    },
    settings: {
      title: "Settings",
      subtitle: "Manage interface language, studio defaults, environment security, Supabase health, and official mascot references.",
      uiLanguageTitle: "Website Interface Language",
      uiLanguageDesc: "Choose the display language for studio menus and controls.",
      uiLanguageDecoupledNote:
        "Changing interface language NEVER alters the spoken dialogue language of your anime projects.",
      studioDefaultsTitle: "Default Studio Preferences",
      studioDefaultsDesc: "Defaults applied when starting new anime projects (overridable per project).",
      defaultVideoLang: "Default Video Dialogue Language",
      defaultResolution: "Default Export Resolution",
      defaultAspectRatio: "Default Aspect Ratio",
      defaultPresenter: "Default Mascot Presenter",
      renderWorkerMode: "FFmpeg Render Worker Mode",
      workerLocal: "Local Worker (Your Computer — Modular Architecture)",
      workerCloud: "Dedicated Cloud Render Worker (Future Ready)",
      configTitle: "Environment Variables & Hardcoded Backend Endpoints",
      configDesc:
        "Secrets are never sent to the browser or written to logs. Provider base URLs are locked inside backend code.",
      endpointsNote:
        "Verified backend endpoints: Sumopod (https://ai.sumopod.com/v1), KiosAPI.com (https://kiosapi.com/v1), & Kiosapi.id (https://api.kiosapi.id/v1).",
      dbHealthTitle: "Supabase Database & Storage Health",
      mascotsTitle: "Official Mascot Visual References (Neoz, Vara, Yuji)",
      mascotsDesc:
        "Upload your owner-approved mascot reference sheets to lock them as canonical Character Identity Lock anchors.",
      uploadRefLabel: "Select PNG/JPG/WebP image (max 10MB)",
      uploadRefButton: "Upload & Lock Reference",
      noRefYet: "No reference image uploaded yet",
      refLockedBadge: "Canonical Reference Locked",
      ownerAccountTitle: "Single-Owner Account Security",
      ownerAccountDesc: "Active session protected by HttpOnly cookies, Next.js Proxy, and Supabase Row Level Security.",
      languageIndonesian: "Bahasa Indonesia",
      languageEnglish: "English",
    },
  },
};

export function getDictionary(lang: UiLanguage): StudioDictionary {
  return DICTIONARIES[lang];
}
