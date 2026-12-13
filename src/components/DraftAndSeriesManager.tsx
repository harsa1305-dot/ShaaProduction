"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  FileText,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  OwnerDraftSummary,
  ProjectManagementCategory,
  StudioSeriesWithEpisodes,
} from "@/lib/studio/draft-series-repository";

export type ProjectManagerInitialView = "projects" | "drafts" | "series" | "completed";

interface DraftAndSeriesManagerProps {
  lang: UiLanguage;
  initialDrafts: OwnerDraftSummary[];
  initialSeries: StudioSeriesWithEpisodes[];
  initialView?: ProjectManagerInitialView;
}

type CategoryFilter = "all" | ProjectManagementCategory;
type SortKey = "updated" | "created" | "title";

type AutosaveStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; version: number }
  | { kind: "failed"; message: string };

const AUTOSAVE_DEBOUNCE_MS = 1200;

export function DraftAndSeriesManager({
  lang,
  initialDrafts,
  initialSeries,
  initialView = "projects",
}: DraftAndSeriesManagerProps) {
  const isId = lang === "id";
  const [tab, setTab] = useState<"drafts" | "series">(
    initialView === "series" ? "series" : "drafts"
  );
  const [drafts, setDrafts] = useState<OwnerDraftSummary[]>(initialDrafts);
  const [seriesList, setSeriesList] = useState<StudioSeriesWithEpisodes[]>(initialSeries);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>(
    initialView === "completed" ? "completed" : initialView === "drafts" ? "draft" : "all"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [contentFilter, setContentFilter] = useState<
    "all" | "entertainment" | "informational"
  >("all");
  const [providerFilter, setProviderFilter] = useState<"all" | "kiosapi" | "kiosapi_id">(
    "all"
  );
  const [sortKey, setSortKey] = useState<SortKey>("updated");
  const [refreshing, setRefreshing] = useState(false);

  // Persistent draft autosave panel
  const [autoTitle, setAutoTitle] = useState("");
  const [autoIdea, setAutoIdea] = useState("");
  const [autoNotes, setAutoNotes] = useState("");
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>({ kind: "idle" });
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveRef = useRef<{
    id: string | null;
    version: number;
    inFlight: boolean;
    pending: { title: string; ideaPrompt: string; draftNotes: string } | null;
  }>({ id: null, version: 0, inFlight: false, pending: null });

  // Permanent delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<OwnerDraftSummary | null>(null);
  const [deleteConfirmTitle, setDeleteConfirmTitle] = useState("");
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [draftTitleInput, setDraftTitleInput] = useState("");
  const [draftNotesInput, setDraftNotesInput] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  // Quick Series form
  const [newSeriesTitle, setNewSeriesTitle] = useState("");
  const [newSeriesPlatform, setNewSeriesPlatform] = useState<"youtube" | "tiktok" | "short">(
    "youtube"
  );
  const [newSeriesEpisodes, setNewSeriesEpisodes] = useState(3);
  const [newSeriesContentType, setNewSeriesContentType] = useState<
    "entertainment" | "informational"
  >("entertainment");
  const [creatingSeries, setCreatingSeries] = useState(false);

  // Quick Add Episode state per series
  const [addingEpSeriesId, setAddingEpSeriesId] = useState<string | null>(null);
  const [newEpTitle, setNewEpTitle] = useState("");
  const [newEpSynopsis, setNewEpSynopsis] = useState("");
  const [newEpDuration, setNewEpDuration] = useState(60);
  const [creatingEp, setCreatingEp] = useState(false);

  const [feedback, setFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  const visibleDrafts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = drafts.filter((d) => {
      if (categoryFilter === "all") {
        if (d.category === "trash") return false;
      } else if (d.category !== categoryFilter) {
        return false;
      }
      if (contentFilter !== "all" && d.contentType !== contentFilter) return false;
      if (providerFilter !== "all" && d.providerSnapshot?.videoProvider !== providerFilter) {
        return false;
      }
      if (q) {
        const hay = `${d.title} ${d.seriesTitle ?? ""} ${d.ideaPrompt}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...filtered].sort((a, b) => {
      if (sortKey === "title") return a.title.localeCompare(b.title);
      if (sortKey === "created") return b.createdAt.localeCompare(a.createdAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [drafts, categoryFilter, contentFilter, providerFilter, searchQuery, sortKey]);

  const categoryCounts = useMemo(() => {
    const counts: Record<ProjectManagementCategory, number> = {
      draft: 0,
      in_production: 0,
      completed: 0,
      cancelled_archive: 0,
      trash: 0,
    };
    for (const d of drafts) counts[d.category] += 1;
    return counts;
  }, [drafts]);

  async function runAutosave(values: {
    title: string;
    ideaPrompt: string;
    draftNotes: string;
  }): Promise<void> {
    const st = autosaveRef.current;
    if (st.inFlight) {
      st.pending = values;
      return;
    }
    if (values.title.trim().length < 2 || values.ideaPrompt.trim().length < 3) {
      setAutosaveStatus({ kind: "idle" });
      return;
    }
    st.inFlight = true;
    setAutosaveStatus({ kind: "saving" });
    try {
      const res = await fetch("/api/creative/projects", {
        method: st.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(
          st.id
            ? {
                projectId: st.id,
                title: values.title.trim(),
                ideaPrompt: values.ideaPrompt.trim(),
                draftNotes: values.draftNotes,
                expectedDraftVersion: st.version,
              }
            : {
                saveAsDraftOnly: true,
                title: values.title.trim(),
                ideaPrompt: values.ideaPrompt.trim(),
                draftNotes: values.draftNotes,
              }
        ),
      });
      const data = (await res.json()) as { draft?: OwnerDraftSummary; error?: string };
      if (!res.ok || !data.draft) {
        throw new Error(data.error ?? "Autosave failed.");
      }
      st.id = data.draft.id;
      st.version = data.draft.draftVersion;
      setAutosaveStatus({ kind: "saved", version: data.draft.draftVersion });
    } catch (err) {
      setAutosaveStatus({
        kind: "failed",
        message: err instanceof Error ? err.message : "Autosave failed.",
      });
    } finally {
      st.inFlight = false;
      const next = st.pending;
      st.pending = null;
      if (next) {
        void runAutosave(next);
      } else {
        void refreshAll();
      }
    }
  }

  function scheduleAutosave(next: { title: string; ideaPrompt: string; draftNotes: string }) {
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      void runAutosave(next);
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  function resetAutosavePanel() {
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveRef.current = { id: null, version: 0, inFlight: false, pending: null };
    setAutoTitle("");
    setAutoIdea("");
    setAutoNotes("");
    setAutosaveStatus({ kind: "idle" });
  }

  const handleTrashToggle = async (draft: OwnerDraftSummary, trashed: boolean) => {
    setSavingId(draft.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/creative/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ projectId: draft.id, trashed }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Gagal memindahkan ke Trash.");
      setFeedback({
        tone: "ok",
        text: trashed
          ? isId
            ? `"${draft.title}" dipindahkan ke Trash (dapat dipulihkan).`
            : `"${draft.title}" moved to Trash (restorable).`
          : isId
            ? `"${draft.title}" dipulihkan dari Trash.`
            : `"${draft.title}" restored from Trash.`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal memperbarui Trash.",
      });
    } finally {
      setSavingId(null);
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget) return;
    setSavingId(deleteTarget.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/creative/projects", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: deleteTarget.id,
          confirmPermanentDelete: true,
          confirmTitle: deleteConfirmTitle.trim(),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Gagal menghapus permanen.");
      setFeedback({
        tone: "ok",
        text: isId
          ? `"${deleteTarget.title}" dihapus permanen.`
          : `"${deleteTarget.title}" permanently deleted.`,
      });
      setDeleteTarget(null);
      setDeleteConfirmTitle("");
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal menghapus permanen.",
      });
    } finally {
      setSavingId(null);
    }
  };

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      const [dRes, sRes] = await Promise.all([
        fetch(`/api/creative/projects?includeArchived=true&includeTrashed=true`, {
          headers: { Accept: "application/json" },
        }),
        fetch("/api/studio/series", { headers: { Accept: "application/json" } }),
      ]);
      const dData = (await dRes.json()) as { drafts?: OwnerDraftSummary[] };
      const sData = (await sRes.json()) as { series?: StudioSeriesWithEpisodes[] };
      if (dRes.ok && Array.isArray(dData.drafts)) setDrafts(dData.drafts);
      if (sRes.ok && Array.isArray(sData.series)) setSeriesList(sData.series);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveDraft = async (target: OwnerDraftSummary) => {
    const draftId = target.id;
    setSavingId(draftId);
    setFeedback(null);
    try {
      const res = await fetch("/api/creative/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: draftId,
          title: draftTitleInput.trim(),
          draftNotes: draftNotesInput,
          expectedDraftVersion: target.draftVersion,
        }),
      });
      const data = (await res.json()) as { draft?: OwnerDraftSummary; error?: string };
      if (!res.ok || !data.draft) {
        throw new Error(data.error ?? "Gagal memperbarui draft.");
      }
      setEditingDraftId(null);
      setFeedback({
        tone: "ok",
        text: isId
          ? `Draft "${data.draft.title}" berhasil disimpan secara persisten ke Supabase ($0).`
          : `Draft "${data.draft.title}" persisted cleanly to Supabase ($0).`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal memperbarui draft.",
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleToggleArchiveDraft = async (draft: OwnerDraftSummary) => {
    setSavingId(draft.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/creative/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          projectId: draft.id,
          draftArchived: !draft.draftArchived,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Gagal mengubah status arsip draft.");
      setFeedback({
        tone: "ok",
        text: !draft.draftArchived
          ? isId
            ? `Draft "${draft.title}" diarsipkan secara aman (data tidak dihapus).`
            : `Draft "${draft.title}" soft-archived safely (data preserved).`
          : isId
            ? `Draft "${draft.title}" dipulihkan dari arsip.`
            : `Draft "${draft.title}" restored from archive.`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal mengubah arsip draft.",
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleCreateSeries = async () => {
    if (newSeriesTitle.trim().length < 2) return;
    setCreatingSeries(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/studio/series", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          title: newSeriesTitle.trim(),
          platform: newSeriesPlatform,
          contentType: newSeriesContentType,
          targetEpisodes:
            newSeriesPlatform === "tiktok"
              ? Math.min(5, Math.max(1, newSeriesEpisodes))
              : Math.max(1, newSeriesEpisodes),
          status: "draft",
        }),
      });
      const data = (await res.json()) as { series?: StudioSeriesWithEpisodes; error?: string };
      if (!res.ok || !data.series) {
        throw new Error(data.error ?? "Gagal membuat series baru.");
      }
      setNewSeriesTitle("");
      setFeedback({
        tone: "ok",
        text: isId
          ? `Series "${data.series.title}" berhasil dibuat (status: draft).`
          : `Series "${data.series.title}" created (status: draft).`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal membuat series.",
      });
    } finally {
      setCreatingSeries(false);
    }
  };

  const handleUpdateSeriesStatus = async (
    seriesId: string,
    status: "draft" | "active" | "completed" | "archived"
  ) => {
    setSavingId(seriesId);
    setFeedback(null);
    try {
      const res = await fetch("/api/studio/series", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ seriesId, status }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Gagal mengubah status series.");
      setFeedback({
        tone: "ok",
        text: isId
          ? `Status series diperbarui menjadi '${status}'.`
          : `Series status updated to '${status}'.`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal mengubah status series.",
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleCreateEpisode = async (seriesId: string) => {
    if (newEpTitle.trim().length < 2) return;
    setCreatingEp(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/studio/episodes", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          seriesId,
          title: newEpTitle.trim(),
          synopsis: newEpSynopsis.trim(),
          targetDurationSeconds: Math.max(12, newEpDuration),
          createLinkedDraftProject: true,
        }),
      });
      const data = (await res.json()) as {
        episode?: { episodeNumber: number; title: string };
        error?: string;
      };
      if (!res.ok || !data.episode) {
        throw new Error(data.error ?? "Gagal menambahkan episode.");
      }
      setAddingEpSeriesId(null);
      setNewEpTitle("");
      setNewEpSynopsis("");
      setFeedback({
        tone: "ok",
        text: isId
          ? `Episode #${data.episode.episodeNumber} "${data.episode.title}" + draft proyek berhasil dibuat.`
          : `Episode #${data.episode.episodeNumber} "${data.episode.title}" + linked draft project created.`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal membuat episode.",
      });
    } finally {
      setCreatingEp(false);
    }
  };

  return (
    <section className="studio-card rounded-2xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center text-[#E11D48]">
            <FolderOpen className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white">
              {isId
                ? "Manajemen Draft Persisten & Series / Episode"
                : "Persistent Drafts & Series / Episode Manager"}
            </h2>
            <p className="text-xs text-gray-400">
              {isId
                ? "Semua draft, series, dan episode tersimpan persisten di Supabase tanpa menghapus data lama."
                : "All drafts, series, and episodes are persisted in Supabase with non-destructive archival."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-[#090A0F] border border-white/10 p-1 text-xs">
            <button
              type="button"
              onClick={() => setTab("drafts")}
              className={`px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                tab === "drafts"
                  ? "bg-[#E11D48] text-white"
                  : "text-gray-400 hover:text-white"
              }`}
            >
              {isId ? `Draft (${drafts.length})` : `Drafts (${drafts.length})`}
            </button>
            <button
              type="button"
              onClick={() => setTab("series")}
              className={`px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                tab === "series"
                  ? "bg-[#E11D48] text-white"
                  : "text-gray-400 hover:text-white"
              }`}
            >
              {isId
                ? `Series & Episode (${seriesList.length})`
                : `Series & Episodes (${seriesList.length})`}
            </button>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => refreshAll()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/12 px-3 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{isId ? "Segarkan" : "Refresh"}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2 border ${
            feedback.tone === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {feedback.tone === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {tab === "drafts" && (
        <div className="space-y-3">
          {/* Persistent draft autosave panel */}
          <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-white flex items-center gap-2">
                <Plus className="h-3.5 w-3.5 text-[#F59E0B]" />
                <span>{isId ? "Draft Baru (Autosave)" : "New Draft (Autosave)"}</span>
              </p>
              <span
                role="status"
                aria-live="polite"
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono border ${
                  autosaveStatus.kind === "saved"
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : autosaveStatus.kind === "failed"
                      ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                      : autosaveStatus.kind === "saving"
                        ? "bg-sky-500/15 text-sky-300 border-sky-500/35"
                        : "bg-white/[0.05] text-gray-400 border-white/12"
                }`}
                title={autosaveStatus.kind === "failed" ? autosaveStatus.message : undefined}
              >
                {autosaveStatus.kind === "saving"
                  ? "Saving..."
                  : autosaveStatus.kind === "saved"
                    ? `Saved (v${autosaveStatus.version})`
                    : autosaveStatus.kind === "failed"
                      ? "Save Failed"
                      : isId
                        ? "Belum disimpan"
                        : "Not saved yet"}
              </span>
            </div>
            <input
              type="text"
              value={autoTitle}
              onChange={(e) => {
                setAutoTitle(e.target.value);
                scheduleAutosave({
                  title: e.target.value,
                  ideaPrompt: autoIdea,
                  draftNotes: autoNotes,
                });
              }}
              placeholder={isId ? "Judul draft..." : "Draft title..."}
              className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
            />
            <textarea
              rows={2}
              value={autoIdea}
              onChange={(e) => {
                setAutoIdea(e.target.value);
                scheduleAutosave({
                  title: autoTitle,
                  ideaPrompt: e.target.value,
                  draftNotes: autoNotes,
                });
              }}
              placeholder={isId ? "Ide / premis cerita..." : "Story idea / premise..."}
              className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
            />
            <textarea
              rows={2}
              value={autoNotes}
              onChange={(e) => {
                setAutoNotes(e.target.value);
                scheduleAutosave({
                  title: autoTitle,
                  ideaPrompt: autoIdea,
                  draftNotes: e.target.value,
                });
              }}
              placeholder={isId ? "Catatan draft..." : "Draft notes..."}
              className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
            />
            <div className="flex items-center justify-between gap-2 text-[11px] text-gray-400">
              <span>
                {isId
                  ? "Tersimpan otomatis ke Supabase ($0). Tidak memulai produksi."
                  : "Autosaved to Supabase ($0). Does not start production."}
              </span>
              <button
                type="button"
                onClick={resetAutosavePanel}
                className="rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1 font-semibold text-gray-200 cursor-pointer"
              >
                {isId ? "Draft Baru Lagi" : "Start Another"}
              </button>
            </div>
          </div>

          {/* Category tabs */}
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {(
              [
                ["all", isId ? "Semua" : "All"],
                ["draft", isId ? "Draft Proyek" : "Draft Projects"],
                ["in_production", isId ? "Dalam Produksi" : "In Production"],
                ["completed", isId ? "Selesai" : "Completed"],
                ["cancelled_archive", isId ? "Dibatalkan / Arsip" : "Cancelled / Archive"],
                ["trash", "Trash"],
              ] as Array<[CategoryFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setCategoryFilter(key)}
                className={`px-3 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                  categoryFilter === key
                    ? "bg-[#E11D48] border-[#E11D48] text-white"
                    : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                }`}
              >
                {label}
                {key !== "all" ? ` (${categoryCounts[key]})` : ""}
              </button>
            ))}
          </div>

          {/* Search / filter / sort */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
            <div className="relative md:col-span-2">
              <Search className="h-3.5 w-3.5 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isId ? "Cari judul, series, ide..." : "Search title, series, idea..."}
                className="w-full rounded-lg bg-[#090A0F] border border-white/15 pl-9 pr-3 py-2 text-white"
              />
            </div>
            <select
              value={contentFilter}
              onChange={(e) =>
                setContentFilter(e.target.value as "all" | "entertainment" | "informational")
              }
              aria-label="Content type filter"
              className="rounded-lg bg-[#090A0F] border border-white/15 px-2.5 py-2 text-white"
            >
              <option value="all">{isId ? "Semua Konten" : "All Content"}</option>
              <option value="entertainment">Entertainment</option>
              <option value="informational">Informational</option>
            </select>
            <div className="flex gap-2">
              <select
                value={providerFilter}
                onChange={(e) =>
                  setProviderFilter(e.target.value as "all" | "kiosapi" | "kiosapi_id")
                }
                aria-label="Video provider filter"
                className="flex-1 rounded-lg bg-[#090A0F] border border-white/15 px-2.5 py-2 text-white"
              >
                <option value="all">{isId ? "Semua Provider" : "All Providers"}</option>
                <option value="kiosapi">KiosAPI.com</option>
                <option value="kiosapi_id">Kiosapi.id</option>
              </select>
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                aria-label="Sort"
                className="flex-1 rounded-lg bg-[#090A0F] border border-white/15 px-2.5 py-2 text-white"
              >
                <option value="updated">{isId ? "Terbaru Diubah" : "Recently Updated"}</option>
                <option value="created">{isId ? "Terbaru Dibuat" : "Recently Created"}</option>
                <option value="title">{isId ? "Judul A–Z" : "Title A–Z"}</option>
              </select>
            </div>
          </div>

          {deleteTarget && (
            <div
              role="alertdialog"
              aria-label="Permanent delete confirmation"
              className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-4 space-y-2.5 text-xs"
            >
              <p className="font-bold text-rose-200">
                {isId ? "Hapus Permanen — tidak dapat dibatalkan" : "Permanent Delete — cannot be undone"}
              </p>
              <p className="text-rose-100/90">
                {isId
                  ? `Ketik judul persis "${deleteTarget.title}" untuk mengonfirmasi.`
                  : `Type the exact title "${deleteTarget.title}" to confirm.`}
              </p>
              <input
                type="text"
                value={deleteConfirmTitle}
                onChange={(e) => setDeleteConfirmTitle(e.target.value)}
                className="w-full rounded-lg bg-[#17181F] border border-rose-500/40 px-3 py-2 text-white"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={
                    savingId === deleteTarget.id ||
                    deleteTarget.hasCompletedRun ||
                    deleteConfirmTitle.trim() !== deleteTarget.title.trim()
                  }
                  onClick={handlePermanentDelete}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 px-3.5 py-1.5 font-bold text-white cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{isId ? "Hapus Permanen" : "Delete Permanently"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteConfirmTitle("");
                  }}
                  className="rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-3 py-1.5 font-semibold text-gray-200 cursor-pointer"
                >
                  {isId ? "Batal" : "Cancel"}
                </button>
              </div>
              {deleteTarget.hasCompletedRun && (
                <p className="text-amber-300">
                  {isId
                    ? "Proyek memiliki run/video selesai — penghapusan permanen diblokir."
                    : "This project has a completed run/video — permanent delete is blocked."}
                </p>
              )}
            </div>
          )}

          {visibleDrafts.length === 0 ? (
            <div className="rounded-xl bg-[#090A0F] border border-white/8 p-5 text-xs text-gray-400">
              {isId
                ? "Belum ada draft proyek tersimpan. Buat proyek baru menggunakan formulir di bawah."
                : "No saved project drafts yet. Create a new project using the wizard below."}
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleDrafts.map((d) => {
                const isEditing = editingDraftId === d.id;
                return (
                  <div
                    key={d.id}
                    className="rounded-xl bg-[#090A0F] border border-white/8 p-4 space-y-3 text-xs"
                  >
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <FileText className="h-3.5 w-3.5 text-[#F59E0B] shrink-0" />
                          <span className="font-bold text-white truncate">{d.title}</span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.06] text-gray-200 border border-white/10">
                            {d.stage}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/12 text-sky-300 border border-sky-500/30">
                            {d.platform.toUpperCase()} · {d.targetDurationSeconds}s · {d.aspectRatio}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-violet-500/12 text-violet-300 border border-violet-500/30">
                            {d.category} · v{d.draftVersion}
                          </span>
                          {d.draftArchived && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/35">
                              {isId ? "Diarsipkan" : "Archived"}
                            </span>
                          )}
                        </div>
                        {d.seriesTitle && (
                          <p className="text-[11px] text-gray-400">
                            Series: <span className="text-gray-200">{d.seriesTitle}</span>
                            {d.episodeNumber !== null ? ` · Ep #${d.episodeNumber}` : ""}
                          </p>
                        )}
                        {d.draftNotes && !isEditing && (
                          <p className="text-[11px] text-gray-300 italic">{d.draftNotes}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Link
                          href={d.resumeUrl}
                          prefetch={false}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] px-3 py-1.5 font-bold text-white"
                        >
                          <span>{isId ? "Lanjutkan" : "Resume"}</span>
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditing) {
                              setEditingDraftId(null);
                            } else {
                              setEditingDraftId(d.id);
                              setDraftTitleInput(d.title);
                              setDraftNotesInput(d.draftNotes);
                            }
                          }}
                          className="rounded-lg bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-1.5 font-semibold text-gray-200 cursor-pointer"
                        >
                          {isEditing ? (isId ? "Tutup" : "Close") : isId ? "Edit" : "Edit"}
                        </button>
                        <button
                          type="button"
                          disabled={savingId === d.id}
                          onClick={() => handleToggleArchiveDraft(d)}
                          className="inline-flex items-center gap-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] px-2.5 py-1.5 font-semibold text-gray-300 cursor-pointer disabled:opacity-50"
                        >
                          {d.draftArchived ? (
                            <RotateCcw className="h-3 w-3" />
                          ) : (
                            <Archive className="h-3 w-3" />
                          )}
                          <span>
                            {d.draftArchived
                              ? isId
                                ? "Pulihkan"
                                : "Restore"
                              : isId
                                ? "Arsipkan"
                                : "Archive"}
                          </span>
                        </button>
                        {d.category === "trash" ? (
                          <>
                            <button
                              type="button"
                              disabled={savingId === d.id}
                              onClick={() => handleTrashToggle(d, false)}
                              className="inline-flex items-center gap-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] px-2.5 py-1.5 font-semibold text-gray-300 cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>{isId ? "Pulihkan dari Trash" : "Restore from Trash"}</span>
                            </button>
                            <button
                              type="button"
                              disabled={savingId === d.id}
                              onClick={() => {
                                setDeleteTarget(d);
                                setDeleteConfirmTitle("");
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 px-2.5 py-1.5 font-semibold text-rose-200 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{isId ? "Hapus Permanen" : "Delete Permanently"}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={savingId === d.id}
                            onClick={() => handleTrashToggle(d, true)}
                            className="inline-flex items-center gap-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] px-2.5 py-1.5 font-semibold text-gray-300 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>{isId ? "Pindah ke Trash" : "Move to Trash"}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditing && (
                      <div className="pt-2 border-t border-white/8 space-y-2.5">
                        <input
                          type="text"
                          value={draftTitleInput}
                          onChange={(e) => setDraftTitleInput(e.target.value)}
                          placeholder={isId ? "Judul draft" : "Draft title"}
                          className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-xs text-white"
                        />
                        <textarea
                          rows={2}
                          value={draftNotesInput}
                          onChange={(e) => setDraftNotesInput(e.target.value)}
                          placeholder={isId ? "Catatan draft persisten..." : "Persistent draft notes..."}
                          className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-xs text-white"
                        />
                        <button
                          type="button"
                          disabled={savingId === d.id || draftTitleInput.trim().length < 2}
                          onClick={() => handleSaveDraft(d)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3.5 py-1.5 font-bold text-white cursor-pointer disabled:opacity-50"
                        >
                          <Save className="h-3.5 w-3.5" />
                          <span>{isId ? "Simpan Draft" : "Save Draft"}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "series" && (
        <div className="space-y-4">
          {/* Quick Create Series */}
          <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs">
            <p className="font-bold text-white flex items-center gap-2">
              <Plus className="h-3.5 w-3.5 text-[#F59E0B]" />
              <span>{isId ? "Buat Series Baru (Draft)" : "Create New Series (Draft)"}</span>
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <input
                type="text"
                value={newSeriesTitle}
                onChange={(e) => setNewSeriesTitle(e.target.value)}
                placeholder={isId ? "Judul series anime..." : "Anime series title..."}
                className="md:col-span-2 rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
              />
              <select
                value={newSeriesPlatform}
                onChange={(e) =>
                  setNewSeriesPlatform(e.target.value as "youtube" | "tiktok" | "short")
                }
                className="rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
              >
                <option value="youtube">YouTube (16:9)</option>
                <option value="tiktok">TikTok (max 5 ep)</option>
                <option value="short">YouTube Shorts</option>
              </select>
              <div className="flex gap-2">
                <select
                  value={newSeriesContentType}
                  onChange={(e) =>
                    setNewSeriesContentType(
                      e.target.value as "entertainment" | "informational"
                    )
                  }
                  className="flex-1 rounded-lg bg-[#17181F] border border-white/15 px-2.5 py-2 text-white"
                >
                  <option value="entertainment">Entertainment</option>
                  <option value="informational">Informational</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={newSeriesPlatform === "tiktok" ? 5 : 50}
                  value={newSeriesEpisodes}
                  onChange={(e) => setNewSeriesEpisodes(Number(e.target.value) || 1)}
                  className="w-16 rounded-lg bg-[#17181F] border border-white/15 px-2 py-2 text-white font-mono"
                  title="Target Episodes"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={creatingSeries || newSeriesTitle.trim().length < 2}
              onClick={handleCreateSeries}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-2 font-bold text-white cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{creatingSeries ? "..." : isId ? "Tambah Series" : "Add Series"}</span>
            </button>
          </div>

          {/* Series list with nested episodes */}
          {seriesList.length === 0 ? (
            <div className="rounded-xl bg-[#090A0F] border border-white/8 p-5 text-xs text-gray-400">
              {isId ? "Belum ada series tersimpan." : "No series saved yet."}
            </div>
          ) : (
            <div className="space-y-3">
              {seriesList.map((s) => (
                <div
                  key={s.id}
                  className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs"
                >
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Clapperboard className="h-4 w-4 text-[#E11D48]" />
                        <span className="font-bold text-white">{s.title}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[0.06] text-gray-200 border border-white/10">
                          {s.platform.toUpperCase()} · {s.contentType}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/12 text-emerald-300 border border-emerald-500/30">
                          {s.episodes.length}/{s.targetEpisodes} ep
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={s.status}
                        disabled={savingId === s.id}
                        onChange={(e) =>
                          handleUpdateSeriesStatus(
                            s.id,
                            e.target.value as "draft" | "active" | "completed" | "archived"
                          )
                        }
                        aria-label={`Status for ${s.title}`}
                        className="rounded-lg bg-[#17181F] border border-white/15 px-2.5 py-1.5 text-xs text-white"
                      >
                        <option value="draft">draft</option>
                        <option value="active">active</option>
                        <option value="completed">completed</option>
                        <option value="archived">archived</option>
                      </select>

                      <button
                        type="button"
                        onClick={() =>
                          setAddingEpSeriesId((prev) => (prev === s.id ? null : s.id))
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] px-3 py-1.5 font-semibold text-white cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{isId ? "Episode Baru" : "New Episode"}</span>
                      </button>
                    </div>
                  </div>

                  {addingEpSeriesId === s.id && (
                    <div className="rounded-lg bg-[#17181F] border border-white/10 p-3 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={newEpTitle}
                          onChange={(e) => setNewEpTitle(e.target.value)}
                          placeholder={isId ? "Judul episode..." : "Episode title..."}
                          className="sm:col-span-2 rounded-lg bg-[#090A0F] border border-white/15 px-3 py-1.5 text-white"
                        />
                        <input
                          type="number"
                          min={12}
                          max={900}
                          value={newEpDuration}
                          onChange={(e) => setNewEpDuration(Number(e.target.value) || 60)}
                          placeholder="Durasi (s)"
                          className="rounded-lg bg-[#090A0F] border border-white/15 px-3 py-1.5 text-white font-mono"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={newEpSynopsis}
                        onChange={(e) => setNewEpSynopsis(e.target.value)}
                        placeholder={isId ? "Sinopsis / ide episode..." : "Episode synopsis / idea..."}
                        className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-1.5 text-white"
                      />
                      <button
                        type="button"
                        disabled={creatingEp || newEpTitle.trim().length < 2}
                        onClick={() => handleCreateEpisode(s.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3.5 py-1.5 font-bold text-white cursor-pointer"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>
                          {creatingEp
                            ? "..."
                            : isId
                              ? "Simpan Episode & Buat Draft Proyek"
                              : "Save Episode & Create Draft Project"}
                        </span>
                      </button>
                    </div>
                  )}

                  {/* Nested episodes */}
                  {s.episodes.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-white/8">
                      {s.episodes.map((ep) => (
                        <div
                          key={ep.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#17181F]/80 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <span className="font-mono text-[#FBBF24] mr-2">
                              Ep #{ep.episodeNumber}
                            </span>
                            <span className="font-semibold text-white">{ep.title}</span>
                            <span className="ml-2 text-[10px] font-mono text-gray-400">
                              {ep.targetDurationSeconds}s · {ep.status}
                            </span>
                          </div>
                          {ep.projectId && (
                            <Link
                              href={`/review?project=${encodeURIComponent(ep.projectId)}`}
                              prefetch={false}
                              className="text-[11px] font-semibold text-[#F59E0B] hover:text-[#FBBF24]"
                            >
                              {isId ? "Buka Workspace →" : "Open Workspace →"}
                            </Link>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
