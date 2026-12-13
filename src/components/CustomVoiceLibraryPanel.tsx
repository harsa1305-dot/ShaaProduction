"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Library,
  Plus,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type {
  CustomVoiceLibraryEntry,
  CustomVoiceLibrarySnapshot,
} from "@/lib/voice/custom-voice-library";

interface CustomVoiceLibraryPanelProps {
  lang: UiLanguage;
  initialLibrary: CustomVoiceLibrarySnapshot;
}

export function CustomVoiceLibraryPanel({
  lang,
  initialLibrary,
}: CustomVoiceLibraryPanelProps) {
  const isId = lang === "id";
  const [library, setLibrary] = useState<CustomVoiceLibrarySnapshot>(initialLibrary);
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [characterSlug, setCharacterSlug] = useState("");
  const [provider, setProvider] = useState<"kiosapi_id" | "kiosapi">("kiosapi_id");
  const [modelId, setModelId] = useState("xai/grok-tts");
  const [providerVoiceId, setProviderVoiceId] = useState("leo");
  const [language, setLanguage] = useState<"id" | "en">("id");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const reloadLibrary = async () => {
    const res = await fetch("/api/voice/library?includeArchived=true", {
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const data = (await res.json()) as CustomVoiceLibrarySnapshot;
      setLibrary(data);
    }
  };

  const handleCreate = async () => {
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/voice/library", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          slug: slug.trim().toLowerCase(),
          displayName: displayName.trim(),
          characterSlug: characterSlug.trim().toLowerCase() || null,
          provider,
          modelId: modelId.trim(),
          providerVoiceId: providerVoiceId.trim() || null,
          sourceType:
            provider === "kiosapi"
              ? "reference_audio_unverified"
              : "verified_preset",
          language,
          notes: notes.trim(),
        }),
      });
      const data = (await res.json()) as {
        entry?: CustomVoiceLibraryEntry;
        error?: string;
      };
      if (!res.ok || !data.entry) {
        throw new Error(data.error ?? "Gagal menambahkan entri Custom Voice Library.");
      }
      setSlug("");
      setDisplayName("");
      setNotes("");
      setFeedback({
        tone: "ok",
        text: isId
          ? `Entri "${data.entry.displayName}" tersimpan ke Custom Voice Library (${data.entry.verificationStatus}).`
          : `Entry "${data.entry.displayName}" saved to Custom Voice Library (${data.entry.verificationStatus}).`,
      });
      await reloadLibrary();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal menyimpan entri suara.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (entry: CustomVoiceLibraryEntry) => {
    setUpdatingId(entry.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/voice/library", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          entryId: entry.id,
          isActive: !entry.isActive,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Gagal mengubah status entri.");
      await reloadLibrary();
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Gagal mengubah status entri.",
      });
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <section id="custom-voice-library" className="studio-card rounded-2xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/35 flex items-center justify-center text-[#F59E0B] shrink-0">
            <Library className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white">
              {isId
                ? "Custom Voice Library & Status Voice Cloning"
                : "Custom Voice Library & Voice Cloning Status"}
            </h2>
            <p className="text-xs text-gray-400">
              {isId
                ? "Katalog preset terverifikasi dan registri suara kustom milik owner. Terpisah dari Voice Identity Bible Neoz, Vara, dan Yuji agar status approval tidak berubah."
                : "Verified preset catalog and owner custom voice registry. Isolated from the Neoz, Vara, and Yuji Voice Identity Bible so approval locks stay untouched."}
            </p>
          </div>
        </div>

        <span
          className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold border self-start ${
            library.tableReady
              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
              : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
          }`}
        >
          {library.tableReady
            ? isId
              ? "DB Library: Ready"
              : "DB Library: Ready"
            : isId
              ? "Menunggu SQL 000013"
              : "Pending SQL 000013"}
        </span>
      </div>

      {/* Honest voice-clone-tts Audit Banner */}
      <div className="rounded-xl bg-[#090A0F] border border-[#F59E0B]/35 p-4 space-y-1.5 text-xs">
        <p className="font-bold text-[#FBBF24] flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>
            {isId
              ? "KiosAPI.com `voice-clone-tts` — Status: BELUM TERVERIFIKASI"
              : "KiosAPI.com `voice-clone-tts` — Status: UNVERIFIED"}
          </span>
        </p>
        <p className="text-gray-300 leading-relaxed">{library.voiceCloningStatus.summary}</p>
      </div>

      {/* Verified Grok TTS Built-In Presets */}
      <div className="space-y-2">
        <p className="text-xs font-bold text-white">
          {isId
            ? "Preset Terverifikasi Kiosapi.id (`xai/grok-tts` · Rp 500 / 1.000 karakter)"
            : "Verified Kiosapi.id Presets (`xai/grok-tts` · Rp 500 / 1,000 chars)"}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
          {library.verifiedBuiltInPresets.grokTts.map((p) => (
            <div
              key={p.id}
              className="rounded-xl bg-[#090A0F] border border-white/10 p-3 space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-white">{p.id}</span>
                <span className="text-[10px] uppercase text-[#FBBF24]">{p.gender}</span>
              </div>
              <p className="text-[11px] text-gray-400 leading-snug">{p.tone}</p>
            </div>
          ))}
        </div>
      </div>

      {!library.tableReady && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-4 py-3 text-xs text-[#FBBF24] flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            {isId
              ? "Tabel `public.custom_voice_library` memerlukan persetujuan owner untuk migrasi `20261214000013_unified_studio_controls_and_voice_library.sql` sebelum menyimpan entri kustom baru ke database."
              : "Table `public.custom_voice_library` requires owner approval to apply `20261214000013_unified_studio_controls_and_voice_library.sql` before persisting new custom entries."}
          </span>
        </div>
      )}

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

      {/* Register Custom Voice Entry Form */}
      <div className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3 text-xs">
        <p className="font-bold text-white flex items-center gap-1.5">
          <Plus className="h-3.5 w-3.5 text-[#E11D48]" />
          <span>
            {isId
              ? "Daftarkan Entri Custom Voice Library ($0)"
              : "Register Custom Voice Library Entry ($0)"}
          </span>
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <input
            type="text"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="slug (mis: narrator-calm-id)"
            className="rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white font-mono"
          />
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={isId ? "Nama tampilan suara..." : "Voice display name..."}
            className="rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
          />
          <input
            type="text"
            value={characterSlug}
            onChange={(e) => setCharacterSlug(e.target.value)}
            placeholder={isId ? "Karakter (opsional: npc-mentor)" : "Character slug (optional)"}
            className="rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white font-mono"
          />
          <select
            value={provider}
            onChange={(e) => {
              const p = e.target.value as "kiosapi_id" | "kiosapi";
              setProvider(p);
              if (p === "kiosapi") {
                setModelId("voice-clone-tts");
                setProviderVoiceId("");
              } else {
                setModelId("xai/grok-tts");
                setProviderVoiceId("leo");
              }
            }}
            className="rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
          >
            <option value="kiosapi_id">Kiosapi.id (Verified TTS)</option>
            <option value="kiosapi">KiosAPI.com (Audio — Unverified)</option>
          </select>
          <input
            type="text"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            placeholder="Model ID"
            className="rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white font-mono"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={providerVoiceId}
              onChange={(e) => setProviderVoiceId(e.target.value)}
              placeholder="Voice ID (opsional)"
              className="flex-1 rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white font-mono"
            />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as "id" | "en")}
              className="rounded-lg bg-[#17181F] border border-white/15 px-2.5 py-2 text-white"
            >
              <option value="id">ID</option>
              <option value="en">EN</option>
            </select>
          </div>
        </div>
        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={isId ? "Catatan gaya vokal / referensi..." : "Vocal tone / reference notes..."}
          className="w-full rounded-lg bg-[#17181F] border border-white/15 px-3 py-2 text-white"
        />
        <button
          type="button"
          disabled={
            !library.tableReady ||
            submitting ||
            slug.trim().length < 2 ||
            displayName.trim().length < 2
          }
          onClick={handleCreate}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-45 px-4 py-2 font-bold text-white cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{submitting ? "..." : isId ? "Simpan ke Library" : "Save to Library"}</span>
        </button>
      </div>

      {/* Persisted Custom Entries */}
      {library.entries.length > 0 && (
        <div className="space-y-2">
          {library.entries.map((entry) => (
            <div
              key={entry.id}
              className="rounded-xl bg-[#090A0F] border border-white/8 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
            >
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-white">{entry.displayName}</span>
                  <span className="font-mono text-[10px] text-gray-400">({entry.slug})</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                      entry.verificationStatus === "verified"
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                        : "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/35"
                    }`}
                  >
                    {entry.verificationStatus}
                  </span>
                  <span className="font-mono text-[10px] text-gray-400">
                    v{entry.version} · {entry.approvalStatus}
                  </span>
                </div>
                <p className="font-mono text-[11px] text-gray-400">
                  {entry.compositeModelId} · voice={entry.providerVoiceId ?? "—"} ·{" "}
                  {entry.language.toUpperCase()}
                </p>
              </div>
              <button
                type="button"
                disabled={updatingId === entry.id}
                onClick={() => handleToggleActive(entry)}
                className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] px-3 py-1.5 font-semibold text-gray-200 cursor-pointer self-start sm:self-center"
              >
                {entry.isActive ? (
                  <Archive className="h-3.5 w-3.5" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>
                  {entry.isActive
                    ? isId
                      ? "Arsipkan"
                      : "Archive"
                    : isId
                      ? "Aktifkan"
                      : "Restore"}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
