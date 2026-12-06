"use client";

import { memo, startTransition, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Coins,
  Film,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { AVAILABLE_GENRES } from "@/lib/creative/constants";
import type {
  ProjectSummaryRecord,
  SelectableCharacterCardData,
  SeriesSummaryRecord,
} from "@/lib/creative/types";
import type { UiLanguage } from "@/lib/i18n/types";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  calculateAlternativeVideoScenarioCosts,
  type VideoGenerationResolution,
} from "@/lib/providers/cost-calculator";
import { resolveVideoProviderLabels } from "@/lib/video/provider-labels";
import type { MediaProviderStatus, VideoProviderId } from "@/lib/video/types";

interface CreateProjectWizardProps {
  lang: UiLanguage;
  initialSeries: SeriesSummaryRecord[];
  initialProjects: ProjectSummaryRecord[];
  selectableCharacters?: SelectableCharacterCardData[];
  activeVideoProvider?: VideoProviderId;
  activeVideoProviderStatus?: MediaProviderStatus;
}

interface SourceDraft {
  id: string;
  title: string;
  sourceUrl: string;
  publisher: string;
  summary: string;
  keyFactsText: string;
}

const DURATION_PRESETS = [18, 24, 30, 60, 180, 300, 600] as const;

function formatUsd(n: number): string {
  return `$${n.toFixed(4)}`;
}

function formatIdr(n: number): string {
  return `Rp ${Math.round(n).toLocaleString("id-ID")}`;
}

export function CreateProjectWizard({
  lang,
  initialSeries,
  initialProjects,
  selectableCharacters,
  activeVideoProvider = "kiosapi",
  activeVideoProviderStatus = "primary_active",
}: CreateProjectWizardProps) {
  const isId = lang === "id";
  const router = useRouter();
  const providerLabels = useMemo(
    () =>
      resolveVideoProviderLabels(
        { activeProvider: activeVideoProvider, status: activeVideoProviderStatus },
        lang
      ),
    [activeVideoProvider, activeVideoProviderStatus, lang]
  );

  const mascotCards = useMemo<SelectableCharacterCardData[]>(
    () =>
      selectableCharacters && selectableCharacters.length > 0
        ? selectableCharacters
        : OFFICIAL_MASCOTS.map((m) => ({
            slug: m.slug,
            characterId: null,
            name: m.name,
            isOfficialMascot: true,
            role: "protagonist",
            personalitySummary: m.personality[lang].join(", "),
            visualSummary: `${m.visual.hair} · ${m.visual.outfit} · ${m.visual.eyes}`,
            accentColor: m.accentHex,
            referenceStoragePath: null,
            referenceSignedUrl: null,
            voiceApproved: false,
            voiceStatusLabel: isId ? "Belum Disetujui (Voice Bible)" : "Voice Approval Pending",
            voiceProfileId: null,
            providerVoiceId: null,
            identityLocked: false,
            lockedAt: null,
            designStatus: "approved",
          })),
    [isId, lang, selectableCharacters]
  );

  const [contentType, setContentType] = useState<"entertainment" | "informational">(
    "entertainment"
  );
  const [title, setTitle] = useState("");
  const [ideaPrompt, setIdeaPrompt] = useState("");
  const [genres, setGenres] = useState<string[]>(["Action", "Fantasy"]);
  const [platform, setPlatform] = useState<
    "youtube" | "tiktok" | "short" | "youtube_teaser"
  >("youtube");
  const [seriesMode, setSeriesMode] = useState<"new" | "existing">("new");
  const [existingSeriesId, setExistingSeriesId] = useState<string>(
    initialSeries[0]?.id ?? ""
  );
  const [seriesTitle, setSeriesTitle] = useState("");
  const [targetEpisodes, setTargetEpisodes] = useState(1);
  const [episodeNumber, setEpisodeNumber] = useState(1);
  const [episodeTitle, setEpisodeTitle] = useState("");
  /** Optional presenter (`null` = tanpa presenter / pure ensemble cast). */
  const [presenterSlug, setPresenterSlug] = useState<MascotSlug | null>("neoz");
  /** Multi-character Main Cast selection (1..12 characters). */
  const [mainCastSlugs, setMainCastSlugs] = useState<string[]>(["neoz"]);
  /** Independent per-character identity locks (unselected characters are NEVER auto-locked). */
  const [lockedCharacterSlugs, setLockedCharacterSlugs] = useState<string[]>([]);
  const [customCastInput, setCustomCastInput] = useState("");
  const [dialogueLanguage, setDialogueLanguage] = useState<"id" | "en">("id");
  const [aspectRatio, setAspectRatio] = useState<"16:9" | "9:16">("16:9");
  /** Decoupled AI generation resolution (`768P` | `2K`). */
  const [generationResolution, setGenerationResolution] =
    useState<VideoGenerationResolution>("768P");
  /** Final FFmpeg export resolution (`720p` | `1080p`). NEVER alters generation cost. */
  const [targetResolution, setTargetResolution] = useState<"1080p" | "720p">("1080p");
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(30);
  const [endingType, setEndingType] = useState<"complete" | "open">("complete");
  const [sources, setSources] = useState<SourceDraft[]>([]);

  const toggleMainCast = (slug: string) => {
    const norm = slug.trim().toLowerCase();
    setMainCastSlugs((prev) => {
      if (prev.includes(norm)) {
        if (prev.length <= 1) return prev; // enforce >= 1 main cast member
        setLockedCharacterSlugs((locks) => locks.filter((l) => l !== norm));
        return prev.filter((s) => s !== norm);
      }
      if (prev.length >= 12) return prev;
      return [...prev, norm];
    });
  };

  const toggleCharacterLock = (slug: string) => {
    const norm = slug.trim().toLowerCase();
    if (!mainCastSlugs.includes(norm)) return;
    setLockedCharacterSlugs((prev) =>
      prev.includes(norm) ? prev.filter((s) => s !== norm) : [...prev, norm]
    );
  };

  const addCustomCastMember = () => {
    const slug = customCastInput
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 50);
    if (slug.length < 2) return;
    setMainCastSlugs((prev) =>
      prev.includes(slug) || prev.length >= 12 ? prev : [...prev, slug]
    );
    setCustomCastInput("");
  };

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const toggleGenre = (genre: string) => {
    setGenres((prev) => {
      if (prev.includes(genre)) {
        return prev.length > 1 ? prev.filter((g) => g !== genre) : prev;
      }
      if (prev.length >= 4) return prev;
      return [...prev, genre];
    });
  };

  const handlePlatformChange = (
    next: "youtube" | "tiktok" | "short" | "youtube_teaser"
  ) => {
    setPlatform(next);
    if (next === "tiktok") {
      setTargetEpisodes((prev) => Math.min(5, Math.max(1, prev)));
      setEpisodeNumber((prev) => Math.min(5, Math.max(1, prev)));
      setAspectRatio("9:16");
    } else if (next === "short" || next === "youtube_teaser") {
      setAspectRatio("9:16");
      setTargetDurationSeconds((prev) => (prev > 60 ? 30 : prev));
    } else {
      setAspectRatio("16:9");
    }
  };

  const addSourceRow = () => {
    if (sources.length >= 15) return;
    setSources((prev) => [
      ...prev,
      {
        id: `src-${Date.now()}-${prev.length}`,
        title: "",
        sourceUrl: "",
        publisher: "",
        summary: "",
        keyFactsText: "",
      },
    ]);
  };

  const updateSourceRow = (
    id: string,
    field: keyof Omit<SourceDraft, "id">,
    value: string
  ) => {
    setSources((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row))
    );
  };

  const removeSourceRow = (id: string) => {
    setSources((prev) => prev.filter((row) => row.id !== id));
  };

  // Single centralized pricing calculator — strictly uses `generationResolution` (NEVER altered by export!)
  const safeDuration = Math.max(12, Math.min(900, Math.round(targetDurationSeconds || 30)));
  const scenarioCost = useMemo(
    () =>
      calculateAlternativeVideoScenarioCosts({
        durationSeconds: safeDuration,
        generationResolution,
        exportResolution: targetResolution,
        preferredClipSeconds: 6,
      }),
    [safeDuration, generationResolution, targetResolution]
  );
  const resPlan = scenarioCost.resolutionPlan;
  const estClips = scenarioCost.minClipCount;
  const rateUsdPerSec = scenarioCost.primaryScenarioUsd.ratePerSecUsd;
  const rateIdrPerSec = scenarioCost.fallbackScenarioIdr.ratePerSecIdr;
  const estPrimaryUsd = scenarioCost.primaryScenarioUsd.totalUsd;
  const estFallbackIdr = scenarioCost.fallbackScenarioIdr.totalIdr;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (title.trim().length < 3) {
      setErrorMsg(
        isId
          ? "Judul proyek minimal 3 karakter."
          : "Project title must be at least 3 characters."
      );
      return;
    }
    if (ideaPrompt.trim().length < 10) {
      setErrorMsg(
        isId
          ? "Ide cerita minimal 10 karakter."
          : "Story idea must be at least 10 characters."
      );
      return;
    }
    if (genres.length === 0) {
      setErrorMsg(isId ? "Pilih minimal 1 genre." : "Select at least 1 genre.");
      return;
    }

    const cleanedSources =
      contentType === "informational"
        ? sources
            .filter((s) => s.title.trim().length > 0 || s.sourceUrl.trim().length > 0)
            .map((s) => ({
              title: s.title.trim(),
              sourceUrl: s.sourceUrl.trim(),
              publisher: s.publisher.trim(),
              summary: s.summary.trim(),
              keyFacts: s.keyFactsText
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line.length >= 2)
                .slice(0, 12),
              verified: true,
            }))
        : [];

    setSubmitting(true);
    try {
      const payload = {
        title: title.trim(),
        ideaPrompt: ideaPrompt.trim(),
        contentType,
        genres,
        platform,
        existingSeriesId:
          seriesMode === "existing" && existingSeriesId ? existingSeriesId : null,
        seriesTitle:
          seriesMode === "new" && seriesTitle.trim().length >= 2
            ? seriesTitle.trim()
            : undefined,
        targetEpisodes:
          platform === "tiktok"
            ? Math.min(5, Math.max(1, targetEpisodes))
            : Math.max(1, targetEpisodes),
        episodeNumber: Math.max(1, episodeNumber),
        episodeTitle:
          episodeTitle.trim().length >= 2 ? episodeTitle.trim() : undefined,
        presenterSlug,
        mainCastSlugs,
        lockedCharacterSlugs,
        dialogueLanguage,
        aspectRatio,
        generationResolution,
        targetResolution,
        targetDurationSeconds: safeDuration,
        endingType,
        informationalSources: cleanedSources,
      };

      const res = await fetch("/api/creative/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        created?: boolean;
        nextUrl?: string;
        project?: ProjectSummaryRecord;
        error?: string;
      };

      if (!res.ok || !data.created || !data.nextUrl) {
        setErrorMsg(
          data.error ??
            (isId ? "Gagal menyimpan proyek ke Supabase." : "Failed to save project.")
        );
        return;
      }

      setSuccessMsg(
        isId
          ? `Proyek "${data.project?.title ?? title}" tersimpan ($0.00 / Rp 0). Membuka Stage 2–4 Creative Review...`
          : `Project "${data.project?.title ?? title}" saved ($0.00 / Rp 0). Redirecting to Stage 2–4 Creative Review...`
      );
      router.push(data.nextUrl);
      startTransition(() => {
        router.refresh();
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isId
            ? "Terjadi kesalahan jaringan saat membuat proyek."
            : "Network error while creating project."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Workflow Breadcrumb */}
      <nav
        aria-label="Creative workflow"
        className="flex flex-wrap items-center gap-2 text-[11px] font-semibold"
      >
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E11D48]/20 border border-[#E11D48]/50 text-white">
          <Sparkles className="h-3 w-3 text-[#E11D48]" />
          1. Create (/create)
        </span>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <Link
          href="/review"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          2–4. Creative Review (/review)
        </Link>
        <ArrowRight className="h-3 w-3 text-gray-500" />
        <Link
          href="/production"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-gray-300 hover:text-white hover:border-white/25 transition-colors"
        >
          5–7. Production Room (/production)
        </Link>
        <span className="ml-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          Stage 1 Save: $0.00 / Rp 0
        </span>
      </nav>

      {/* Alerts */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}
      {successMsg && (
        <div
          role="status"
          className="rounded-xl bg-emerald-500/15 border border-emerald-500/40 px-4 py-3 text-xs text-emerald-200 flex items-start gap-2.5"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Stage 1 Creation Form */}
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Left 2 Columns — Core Creative Inputs */}
          <div className="xl:col-span-2 space-y-6">
            {/* Content Type & Story Idea */}
            <section className="studio-card rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-white">
                  {isId ? "1. Tipe Konten & Ide Cerita" : "1. Content Type & Story Idea"}
                </h2>
                <span className="text-[11px] font-mono text-gray-400">
                  Zod Strict · Supabase Persisted
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(
                  [
                    {
                      id: "entertainment",
                      title: isId ? "Entertainment Anime" : "Entertainment Anime",
                      desc: isId
                        ? "Serial fiksi, aksi, komedi, misteri, drama, fantasi, atau sci-fi."
                        : "Fiction series, action, comedy, mystery, drama, fantasy, or sci-fi.",
                    },
                    {
                      id: "informational",
                      title: isId ? "Informational / Edukasi" : "Informational / Educational",
                      desc: isId
                        ? "Sains, sejarah, teknologi, psikologi dengan sumber riset terisolasi per proyek."
                        : "Science, history, technology, or psychology with project-isolated verified sources.",
                    },
                  ] as const
                ).map((item) => {
                  const active = contentType === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setContentType(item.id)}
                      className={`text-left rounded-xl p-4 border transition-colors cursor-pointer ${
                        active
                          ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      <p className="text-sm font-bold">{item.title}</p>
                      <p className="text-[11px] text-gray-400 mt-1 leading-relaxed">
                        {item.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="project-title"
                  className="text-xs font-semibold text-gray-200 block"
                >
                  {isId ? "Judul Proyek Anime *" : "Anime Project Title *"}
                </label>
                <input
                  id="project-title"
                  type="text"
                  required
                  minLength={3}
                  maxLength={140}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={
                    isId
                      ? "Contoh: Gerbang Cahaya Neo-Jakarta"
                      : "Example: Gates of Neo-Jakarta"
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 focus:border-[#E11D48] focus:outline-none px-4 py-2.5 text-sm text-white placeholder:text-gray-500"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="idea-prompt"
                  className="text-xs font-semibold text-gray-200 block"
                >
                  {isId ? "Ide Cerita / Premis Utama *" : "Core Story Idea / Premise *"}
                </label>
                <textarea
                  id="idea-prompt"
                  required
                  minLength={10}
                  maxLength={4000}
                  rows={4}
                  value={ideaPrompt}
                  onChange={(e) => setIdeaPrompt(e.target.value)}
                  placeholder={
                    isId
                      ? "Jelaskan premis cerita, konflik utama, nuansa visual, atau topik fakta yang ingin dibawakan Neoz, Vara, dan Yuji..."
                      : "Describe the story premise, main conflict, visual mood, or factual topic presented by Neoz, Vara, and Yuji..."
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 focus:border-[#E11D48] focus:outline-none px-4 py-3 text-xs sm:text-sm text-white placeholder:text-gray-500 leading-relaxed"
                />
                <p className="text-[11px] text-gray-500 flex justify-between">
                  <span>
                    {isId ? "Minimal 10 karakter." : "Minimum 10 characters."}
                  </span>
                  <span className="font-mono">{ideaPrompt.length} / 4000</span>
                </p>
              </div>

              {/* Genres (1..4) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-gray-200">
                    {isId ? "Genre (Pilih 1–4) *" : "Genres (Select 1–4) *"}
                  </span>
                  <span className="font-mono text-[#FBBF24]">{genres.length}/4</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {AVAILABLE_GENRES.map((genre) => {
                    const selected = genres.includes(genre);
                    return (
                      <button
                        key={genre}
                        type="button"
                        onClick={() => toggleGenre(genre)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                          selected
                            ? "bg-[#E11D48] border-[#E11D48] text-white"
                            : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25 hover:text-white"
                        }`}
                      >
                        {genre}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Informational Sources (shown when contentType === "informational") */}
            {contentType === "informational" && (
              <section className="studio-card rounded-2xl p-6 space-y-4 border border-[#F59E0B]/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-[#F59E0B]" />
                    <h2 className="text-base font-bold text-white">
                      {isId
                        ? "Sumber Riset Terverifikasi (Terisolasi per Proyek)"
                        : "Verified Research Sources (Project-Isolated)"}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={addSourceRow}
                    disabled={sources.length >= 15}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{isId ? "Tambah Sumber" : "Add Source"}</span>
                  </button>
                </div>
                <p className="text-xs text-gray-400">
                  {isId
                    ? "Opsional di Stage 1 (dapat ditambahkan lagi saat Stage 2). Semua fakta hanya terikat pada proyek ini agar tidak mencemari proyek lain."
                    : "Optional in Stage 1 (can also be added in Stage 2). All sources remain strictly isolated to this project."}
                </p>

                {sources.length === 0 ? (
                  <p className="rounded-xl bg-[#090A0F] border border-white/8 px-4 py-3 text-xs text-gray-500">
                    {isId
                      ? "Belum ada sumber ditambahkan. Klik \"Tambah Sumber\" untuk menyertakan referensi URL resmi."
                      : "No sources added yet. Click \"Add Source\" to include verified reference URLs."}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {sources.map((src, idx) => (
                      <div
                        key={src.id}
                        className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[#FBBF24]">
                            {isId ? `Sumber #${idx + 1}` : `Source #${idx + 1}`}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeSourceRow(src.id)}
                            className="inline-flex items-center gap-1 text-rose-300 hover:text-rose-200 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{isId ? "Hapus" : "Remove"}</span>
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            required
                            value={src.title}
                            onChange={(e) =>
                              updateSourceRow(src.id, "title", e.target.value)
                            }
                            placeholder={isId ? "Judul artikel / jurnal *" : "Article / paper title *"}
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                          <input
                            type="url"
                            required
                            value={src.sourceUrl}
                            onChange={(e) =>
                              updateSourceRow(src.id, "sourceUrl", e.target.value)
                            }
                            placeholder="https://example.org/source *"
                            className="rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                          />
                        </div>
                        <input
                          type="text"
                          value={src.publisher}
                          onChange={(e) =>
                            updateSourceRow(src.id, "publisher", e.target.value)
                          }
                          placeholder={isId ? "Penerbit / institusi" : "Publisher / institution"}
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                        />
                        <textarea
                          rows={2}
                          value={src.summary}
                          onChange={(e) =>
                            updateSourceRow(src.id, "summary", e.target.value)
                          }
                          placeholder={isId ? "Ringkasan singkat sumber..." : "Brief source summary..."}
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                        />
                        <textarea
                          rows={2}
                          value={src.keyFactsText}
                          onChange={(e) =>
                            updateSourceRow(src.id, "keyFactsText", e.target.value)
                          }
                          placeholder={
                            isId
                              ? "Fakta kunci (satu fakta per baris)..."
                              : "Key facts (one fact per line)..."
                          }
                          className="w-full rounded-lg bg-[#14161D] border border-white/10 px-3 py-2 text-white placeholder:text-gray-500"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Platform, Series & Episode */}
            <section className="studio-card rounded-2xl p-6 space-y-5">
              <h2 className="text-base font-bold text-white">
                {isId ? "2. Platform, Serial & Episode" : "2. Platform, Series & Episode"}
              </h2>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                {(
                  [
                    { id: "youtube", label: "YouTube", hint: "16:9 · 1–100 eps" },
                    { id: "tiktok", label: "TikTok Series", hint: "9:16 · max 5 eps" },
                    { id: "short", label: "YouTube Shorts", hint: "9:16 · <= 60s" },
                    { id: "youtube_teaser", label: "Teaser 30s", hint: "9:16 · promo" },
                  ] as const
                ).map((p) => {
                  const active = platform === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handlePlatformChange(p.id)}
                      className={`rounded-xl p-3 border text-left transition-colors cursor-pointer ${
                        active
                          ? "bg-[#E11D48]/15 border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      <span className="font-bold block">{p.label}</span>
                      <span className="text-[10px] text-gray-400 font-mono">{p.hint}</span>
                    </button>
                  );
                })}
              </div>

              {initialSeries.length > 0 && (
                <div className="flex flex-wrap gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSeriesMode("new")}
                    className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                      seriesMode === "new"
                        ? "bg-white/[0.12] border-white/30 text-white"
                        : "bg-[#090A0F] border-white/10 text-gray-400"
                    }`}
                  >
                    {isId ? "Buat Serial Baru" : "Create New Series"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSeriesMode("existing")}
                    className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                      seriesMode === "existing"
                        ? "bg-white/[0.12] border-white/30 text-white"
                        : "bg-[#090A0F] border-white/10 text-gray-400"
                    }`}
                  >
                    {isId
                      ? `Lanjutkan Serial (${initialSeries.length})`
                      : `Attach to Existing Series (${initialSeries.length})`}
                  </button>
                </div>
              )}

              {seriesMode === "existing" && initialSeries.length > 0 ? (
                <div className="space-y-1.5 text-xs">
                  <label
                    htmlFor="existing-series"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId ? "Pilih Serial" : "Select Series"}
                  </label>
                  <select
                    id="existing-series"
                    value={existingSeriesId}
                    onChange={(e) => setExistingSeriesId(e.target.value)}
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white"
                  >
                    {initialSeries.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} ({s.platform} · {s.status} · target {s.targetEpisodes} ep)
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="sm:col-span-2 space-y-1.5">
                    <label
                      htmlFor="series-title"
                      className="font-semibold text-gray-200 block"
                    >
                      {isId ? "Nama Serial (opsional)" : "Series Title (optional)"}
                    </label>
                    <input
                      id="series-title"
                      type="text"
                      maxLength={140}
                      value={seriesTitle}
                      onChange={(e) => setSeriesTitle(e.target.value)}
                      placeholder={
                        isId
                          ? "Kosongkan untuk samakan dengan judul proyek"
                          : "Leave blank to match project title"
                      }
                      className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white placeholder:text-gray-500"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="target-episodes"
                      className="font-semibold text-gray-200 block"
                    >
                      {isId
                        ? `Target Episode${platform === "tiktok" ? " (Max 5)" : ""}`
                        : `Target Episodes${platform === "tiktok" ? " (Max 5)" : ""}`}
                    </label>
                    <input
                      id="target-episodes"
                      type="number"
                      min={1}
                      max={platform === "tiktok" ? 5 : 100}
                      value={targetEpisodes}
                      onChange={(e) => {
                        const raw = Number(e.target.value) || 1;
                        const capped =
                          platform === "tiktok"
                            ? Math.min(5, Math.max(1, raw))
                            : Math.min(100, Math.max(1, raw));
                        setTargetEpisodes(capped);
                        if (episodeNumber > capped) setEpisodeNumber(capped);
                      }}
                      className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="space-y-1.5">
                  <label
                    htmlFor="episode-number"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId ? "Nomor Episode" : "Episode Number"}
                  </label>
                  <input
                    id="episode-number"
                    type="number"
                    min={1}
                    max={seriesMode === "new" ? targetEpisodes : 100}
                    value={episodeNumber}
                    onChange={(e) =>
                      setEpisodeNumber(Math.max(1, Number(e.target.value) || 1))
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white font-mono"
                  />
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="episode-title"
                    className="font-semibold text-gray-200 block"
                  >
                    {isId ? "Judul Episode (opsional)" : "Episode Title (optional)"}
                  </label>
                  <input
                    id="episode-title"
                    type="text"
                    maxLength={140}
                    value={episodeTitle}
                    onChange={(e) => setEpisodeTitle(e.target.value)}
                    placeholder={
                      isId
                        ? `Default: Episode ${episodeNumber}: ${title || "Judul Proyek"}`
                        : `Default: Episode ${episodeNumber}: ${title || "Project Title"}`
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2.5 text-white placeholder:text-gray-500"
                  />
                </div>
              </div>
            </section>

            {/* 3. Multi-Character Main Cast + Optional Presenter + Independent Identity Lock */}
            <section className="studio-card rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#F59E0B]" />
                  <div>
                    <h2 className="text-base font-bold text-white">
                      {isId
                        ? "3. Main Cast (Multi-Karakter) & Presenter Opsional"
                        : "3. Main Cast (Multi-Character) & Optional Presenter"}
                    </h2>
                    <p className="text-[11px] text-gray-400">
                      {isId
                        ? "Pilih 1 atau lebih karakter utama. Identitas Neoz, Vara, dan Yuji dilindungi; kunci identitas dapat diaktifkan terpisah per karakter terpilih."
                        : "Select 1 or more main cast characters. Neoz, Vara, and Yuji canonical identities stay protected; identity lock is independent per selected character."}
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-[#E11D48]/15 text-white border border-[#E11D48]/40">
                  {isId ? `Dipilih: ${mainCastSlugs.length}` : `Selected: ${mainCastSlugs.length}`}
                </span>
              </div>

              {/* Selectable Official Mascot Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
                {mascotCards.map((card) => {
                  const selected = mainCastSlugs.includes(card.slug);
                  const projectLocked = lockedCharacterSlugs.includes(card.slug);
                  const isPres = presenterSlug === card.slug;
                  return (
                    <div
                      key={card.slug}
                      className={`rounded-xl p-3.5 border flex flex-col justify-between gap-3 transition-colors ${
                        selected
                          ? "bg-white/[0.07] border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleMainCast(card.slug)}
                        className="text-left space-y-2.5 cursor-pointer"
                      >
                        {/* Reference Image Thumbnail */}
                        <div className="aspect-[16/10] w-full rounded-lg bg-[#14161D] border border-white/8 overflow-hidden flex items-center justify-center relative">
                          {card.referenceSignedUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={card.referenceSignedUrl}
                              alt={`${card.name} reference`}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div
                              className="h-10 w-10 rounded-lg flex items-center justify-center font-black text-xs text-white border border-white/15"
                              style={{ backgroundColor: `${card.accentColor}33` }}
                            >
                              {card.name.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <span
                            className={`absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold border ${
                              selected
                                ? "bg-[#E11D48] border-[#E11D48] text-white"
                                : "bg-[#090A0F]/90 border-white/15 text-gray-400"
                            }`}
                          >
                            {selected ? (isId ? "DIPILIH" : "SELECTED") : isId ? "TIDAK DIPILIH" : "UNSELECTED"}
                          </span>
                          {isPres && (
                            <span className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#F59E0B] text-[#090A0F]">
                              PRESENTER
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-1">
                          <span className="font-extrabold text-sm flex items-center gap-1.5 text-white">
                            <span
                              className="h-2.5 w-2.5 rounded-full inline-block shrink-0"
                              style={{ backgroundColor: card.accentColor }}
                            />
                            {card.name}
                          </span>
                          <span
                            className={`text-[10px] font-mono ${
                              card.voiceApproved ? "text-emerald-300" : "text-[#FBBF24]"
                            }`}
                          >
                            {card.voiceApproved ? "Voice OK" : "Voice Pending"}
                          </span>
                        </div>

                        <p className="text-[11px] text-gray-300 line-clamp-2 leading-snug">
                          {card.personalitySummary}
                        </p>
                        <p className="text-[10px] text-gray-500 line-clamp-2">
                          {card.visualSummary}
                        </p>
                      </button>

                      {/* Independent Per-Character Identity Lock (never auto-locks unselected!) */}
                      <div className="pt-2 border-t border-white/8 flex items-center justify-between gap-2 text-[10px]">
                        <span
                          className={`font-mono ${
                            projectLocked
                              ? "text-emerald-300"
                              : card.identityLocked
                                ? "text-sky-300"
                                : "text-gray-500"
                          }`}
                        >
                          {projectLocked
                            ? "Project Lock: ON"
                            : card.identityLocked
                              ? "Ref Lock: Ready"
                              : "Unlocked"}
                        </span>
                        <button
                          type="button"
                          disabled={!selected}
                          onClick={() => toggleCharacterLock(card.slug)}
                          className={`px-2 py-1 rounded-md font-semibold border cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                            projectLocked
                              ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-200"
                              : "bg-white/[0.05] border-white/12 text-gray-200 hover:border-white/30"
                          }`}
                        >
                          {projectLocked
                            ? isId
                              ? "Terkunci"
                              : "Locked"
                            : isId
                              ? "Kunci Cast"
                              : "Lock Cast"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Optional Custom Original / NPC Cast Member */}
              <div className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 space-y-2.5 text-xs">
                <p className="font-semibold text-gray-200">
                  {isId
                    ? "Tambah Karakter Original / NPC ke Main Cast (opsional)"
                    : "Add Original / NPC Character to Main Cast (optional)"}
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    maxLength={50}
                    value={customCastInput}
                    onChange={(e) => setCustomCastInput(e.target.value)}
                    placeholder={
                      isId
                        ? "Contoh: kairo_detektif atau sora_mentor"
                        : "Example: kairo_detective or sora_mentor"
                    }
                    className="flex-1 min-w-[180px] rounded-lg bg-[#14161D] border border-white/12 px-3 py-1.5 text-white placeholder:text-gray-500 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={addCustomCastMember}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{isId ? "Tambah" : "Add"}</span>
                  </button>
                </div>
                {mainCastSlugs.some((s) => !["neoz", "vara", "yuji"].includes(s)) && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {mainCastSlugs
                      .filter((s) => !["neoz", "vara", "yuji"].includes(s))
                      .map((slug) => (
                        <span
                          key={slug}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-500/15 border border-sky-500/35 text-sky-200 font-mono text-[11px]"
                        >
                          {slug}
                          <button
                            type="button"
                            onClick={() => toggleMainCast(slug)}
                            className="text-rose-300 hover:text-white cursor-pointer"
                            aria-label={`Remove ${slug}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                  </div>
                )}
              </div>

              {/* Separate Optional Presenter Selector (1 mascot OR null = Tanpa Presenter) */}
              <div className="space-y-2 text-xs pt-2 border-t border-white/8">
                <span className="font-semibold text-gray-200 block">
                  {isId
                    ? "Presenter Episode (Opsional — terpisah dari Main Cast)"
                    : "Episode Presenter (Optional — decoupled from Main Cast)"}
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => setPresenterSlug(null)}
                    className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                      presenterSlug === null
                        ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]"
                        : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                    }`}
                  >
                    {isId ? "Tanpa Presenter" : "No Presenter"}
                  </button>
                  {OFFICIAL_MASCOTS.map((m) => (
                    <button
                      key={m.slug}
                      type="button"
                      onClick={() => setPresenterSlug(m.slug)}
                      className={`rounded-lg py-2 px-3 text-[11px] font-semibold border cursor-pointer ${
                        presenterSlug === m.slug
                          ? "bg-[#E11D48] border-[#E11D48] text-white"
                          : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                      }`}
                    >
                      {m.name}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Right Column — Technical Specs, Live USD/IDR Estimate & Submit */}
          <div className="space-y-6">
            <section className="studio-card rounded-2xl p-6 space-y-4 text-xs">
              <h2 className="text-base font-bold text-white">
                {isId ? "4. Spesifikasi Teknis" : "4. Technical Specifications"}
              </h2>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="dialogue-lang" className="font-semibold text-gray-200 block">
                    {isId ? "Bahasa Dialog *" : "Dialogue Lang *"}
                  </label>
                  <select
                    id="dialogue-lang"
                    value={dialogueLanguage}
                    onChange={(e) =>
                      setDialogueLanguage(e.target.value === "en" ? "en" : "id")
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white"
                  >
                    <option value="id">Indonesia (ID)</option>
                    <option value="en">English (EN)</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="ending-type" className="font-semibold text-gray-200 block">
                    {isId ? "Tipe Ending" : "Ending Type"}
                  </label>
                  <select
                    id="ending-type"
                    value={endingType}
                    onChange={(e) =>
                      setEndingType(e.target.value === "open" ? "open" : "complete")
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3 py-2 text-white"
                  >
                    <option value="complete">
                      {isId ? "Tuntas (Complete)" : "Complete"}
                    </option>
                    <option value="open">
                      {isId ? "Terbuka (Cliffhanger)" : "Open / Cliffhanger"}
                    </option>
                  </select>
                </div>
              </div>
              <p className="text-[11px] text-gray-500">
                {isId
                  ? "Bahasa dialog & subtitle terpisah dari bahasa antarmuka dashboard."
                  : "Dialogue & subtitle language is decoupled from dashboard UI language."}
              </p>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">Aspect Ratio</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(["16:9", "9:16"] as const).map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => setAspectRatio(ratio)}
                        className={`rounded-lg py-2 font-mono font-bold border cursor-pointer ${
                          aspectRatio === ratio
                            ? "bg-[#E11D48] border-[#E11D48] text-white"
                            : "bg-[#090A0F] border-white/10 text-gray-300"
                        }`}
                      >
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Decoupled Generation Resolution (determines billing rate!) */}
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">
                    {isId
                      ? "Generation Resolution (Tarif AI)"
                      : "Generation Resolution (AI Rate)"}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "768P", sub: "$0.096/s · Rp2.500/s" },
                        { id: "2K", sub: "$0.156/s · Rp4.000/s" },
                      ] as const
                    ).map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setGenerationResolution(g.id)}
                        className={`rounded-lg py-2 px-2 font-mono border cursor-pointer text-center ${
                          generationResolution === g.id
                            ? "bg-[#E11D48] border-[#E11D48] text-white"
                            : "bg-[#090A0F] border-white/10 text-gray-300"
                        }`}
                      >
                        <span className="font-bold block">{g.id}</span>
                        <span className="text-[9px] opacity-85 block">{g.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Independent Final Export Resolution (NEVER alters AI rate!) */}
                <div className="space-y-1.5">
                  <span className="font-semibold text-gray-200 block">
                    {isId
                      ? "Final Export Resolution (FFmpeg — tidak ubah tarif)"
                      : "Final Export Resolution (FFmpeg — never alters rate)"}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "720p", label: "720P" },
                        { id: "1080p", label: "1080P" },
                      ] as const
                    ).map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        onClick={() => setTargetResolution(res.id)}
                        className={`rounded-lg py-2 font-mono font-bold border cursor-pointer ${
                          targetResolution === res.id
                            ? "bg-white/[0.15] border-[#F59E0B] text-[#FBBF24]"
                            : "bg-[#090A0F] border-white/10 text-gray-300"
                        }`}
                      >
                        {res.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div
                className={`rounded-lg px-3 py-2 text-[11px] border ${
                  resPlan.isUpscaled
                    ? "bg-[#F59E0B]/12 border-[#F59E0B]/40 text-[#FBBF24]"
                    : "bg-[#090A0F] border-white/8 text-gray-300"
                }`}
              >
                <p className="font-bold">{resPlan.conversionLabel}</p>
                <p className="text-[10px] opacity-85 font-mono mt-0.5">
                  {generationResolution} → {resPlan.exportResolutionLabel} ({resPlan.conversionType} · Lanczos @ 24 FPS)
                </p>
              </div>

              {/* Duration */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="target-duration"
                    className="font-semibold text-gray-200"
                  >
                    {isId ? "Target Durasi (detik)" : "Target Duration (seconds)"}
                  </label>
                  <span className="font-mono text-[#FBBF24]">
                    ~{estClips} {isId ? "klip (4–12s)" : "clips (4–12s)"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {DURATION_PRESETS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setTargetDurationSeconds(sec)}
                      className={`px-2.5 py-1 rounded-md font-mono text-[11px] border cursor-pointer ${
                        safeDuration === sec
                          ? "bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]"
                          : "bg-[#090A0F] border-white/10 text-gray-400 hover:text-white"
                      }`}
                    >
                      {sec >= 60 ? `${sec / 60}m` : `${sec}s`}
                    </button>
                  ))}
                </div>
                <input
                  id="target-duration"
                  type="number"
                  min={12}
                  max={900}
                  value={targetDurationSeconds}
                  onChange={(e) =>
                    setTargetDurationSeconds(
                      Math.max(12, Math.min(900, Number(e.target.value) || 12))
                    )
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/12 px-3.5 py-2 text-white font-mono"
                />
              </div>
            </section>

            {/* Separated USD & IDR Alternative Routing Scenarios Card */}
            <section className="studio-card rounded-2xl p-6 space-y-3 text-xs border border-[#F59E0B]/25">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-white text-sm">
                  <Coins className="h-4 w-4 text-[#F59E0B]" />
                  <span>
                    {isId ? "Estimasi Skenario Provider" : "Alternative Provider Estimates"}
                  </span>
                </div>
              </div>
              <div className="rounded-lg bg-white/[0.04] border border-white/10 px-3 py-1.5 text-[10px] font-semibold text-emerald-300">
                {providerLabels.activeHeading}:{" "}
                <strong className="text-white">{providerLabels.activeDisplayName}</strong>{" "}
                ({providerLabels.activeCurrency})
              </div>
              <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="text-gray-300 font-semibold">
                    {providerLabels.primaryRoleLabel} · KiosAPI.com (USD)
                  </span>
                  <span className="text-emerald-300 font-mono">
                    {providerLabels.primaryStatusBadge}
                  </span>
                </div>
                <p className="text-lg font-extrabold font-mono text-white">
                  {formatUsd(estPrimaryUsd)}
                </p>
                <p className="text-[10px] font-mono text-gray-500">
                  {safeDuration}s × ${rateUsdPerSec.toFixed(3)}/s (Gen {generationResolution})
                </p>
              </div>
              <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="text-gray-300 font-semibold">
                    {providerLabels.secondaryRoleLabel} · Kiosapi.id (IDR)
                  </span>
                  <span className="text-[#FBBF24] font-mono">
                    {providerLabels.secondaryStatusBadge}
                  </span>
                </div>
                <p className="text-lg font-extrabold font-mono text-[#FBBF24]">
                  {formatIdr(estFallbackIdr)}
                </p>
                <p className="text-[10px] font-mono text-gray-500">
                  {safeDuration}s × Rp {rateIdrPerSec.toLocaleString("id-ID")}/s (Gen{" "}
                  {resPlan.kiosApiIdOption})
                </p>
              </div>
              <p className="text-[10px] text-gray-400 leading-relaxed">
                {providerLabels.routingExplanation}
              </p>
              <p className="text-[10px] text-[#FBBF24] leading-relaxed">
                {providerLabels.costSeparationExplanation}
              </p>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-3 text-xs font-extrabold text-white transition-colors cursor-pointer"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {submitting
                    ? isId
                      ? "Menyimpan Proyek..."
                      : "Saving Project..."
                    : isId
                      ? "Simpan Proyek & Lanjut ke Stage 2 ($0.00)"
                      : "Save Project & Go to Stage 2 ($0.00)"}
                </span>
              </button>
            </section>
          </div>
        </div>
      </form>

      {/* Owner's Saved Projects List (memoized so typing in Stage 1 inputs skips list re-renders) */}
      <SavedProjectsSection
        isId={isId}
        projects={initialProjects}
        seriesCount={initialSeries.length}
      />
    </div>
  );
}

const SavedProjectsSection = memo(function SavedProjectsSection({
  isId,
  projects,
  seriesCount,
}: {
  isId: boolean;
  projects: ProjectSummaryRecord[];
  seriesCount: number;
}) {
  return (
    <section className="studio-card rounded-2xl p-6 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-[#E11D48]" />
          <h2 className="text-base font-bold text-white">
            {isId
              ? `Proyek Anime Tersimpan (${projects.length})`
              : `Saved Anime Projects (${projects.length})`}
          </h2>
        </div>
        <span className="text-[11px] font-mono text-gray-400">
          {seriesCount} {isId ? "serial" : "series"}
        </span>
      </div>

      {projects.length === 0 ? (
        <div className="rounded-xl bg-[#090A0F] border border-white/8 p-5 text-xs text-gray-400">
          {isId
            ? "Belum ada proyek anime tersimpan di Supabase. Isi form Stage 1 di atas untuk memulai episode pertama Anda."
            : "No anime projects stored in Supabase yet. Complete the Stage 1 form above to start your first episode."}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
          {projects.map((proj) => (
            <div
              key={proj.id}
              className="studio-list-item rounded-xl bg-[#090A0F] border border-white/10 p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-bold text-sm text-white leading-snug">
                    {proj.title}
                    {proj.episodeNumber
                      ? ` · EP ${String(proj.episodeNumber).padStart(2, "0")}`
                      : ""}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase bg-white/[0.06] border border-white/12 text-[#FBBF24] shrink-0">
                    {proj.stage}
                  </span>
                </div>
                <p className="text-[11px] text-gray-400 line-clamp-2">
                  {proj.ideaPrompt}
                </p>
                <p className="text-[10px] font-mono text-gray-500">
                  {proj.contentType} · {proj.platform} · {proj.aspectRatio} · Gen{" "}
                  {proj.generationResolution ?? (proj.targetResolution === "720p" ? "768P" : "2K")}{" "}
                  → {proj.targetResolution.toUpperCase()} · {proj.targetDurationSeconds}s ·{" "}
                  {proj.dialogueLanguage.toUpperCase()} · cast:{" "}
                  {(proj.mainCastSlugs ?? [proj.presenterSlug ?? "neoz"]).join(", ")} ·
                  presenter: {proj.presenterSlug ?? "none"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 pt-2 border-t border-white/8">
                <Link
                  href={`/review?project=${encodeURIComponent(proj.id)}`}
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48]/18 hover:bg-[#E11D48]/30 border border-[#E11D48]/40 px-3 py-1.5 text-[11px] font-bold text-white transition-colors"
                >
                  <span>{isId ? "Buka Creative Review" : "Open Review"}</span>
                  <ArrowRight className="h-3 w-3" />
                </Link>
                <Link
                  href={`/production?project=${encodeURIComponent(proj.id)}`}
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 px-3 py-1.5 text-[11px] font-semibold text-gray-200 transition-colors"
                >
                  <span>{isId ? "Production Room" : "Production"}</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
