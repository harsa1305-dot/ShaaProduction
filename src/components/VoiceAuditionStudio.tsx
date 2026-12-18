"use client";

import { startTransition, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  Coins,
  Database,
  Headphones,
  Lock,
  Mic,
  Play,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Unlock,
  Users,
  Volume2,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import { OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import {
  calculateKiosApiIdTtsCostIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import type { KiosApiIdIndonesianVoiceId } from "@/lib/providers/voice-presets";
import Link from "next/link";
import {
  checkBilingualVoiceConsistency,
  clampExpressiveSpeed,
  computeMascotBilingualAuditionStatus,
  EXPRESSIVE_SPEED_MAX,
  EXPRESSIVE_SPEED_MIN,
  getCharacterBaselineSpeed,
} from "@/lib/voice/expressive-cues";
import {
  AUDITION_EVALUATION_CRITERIA,
  AUDITION_SCRIPTS,
  computeAuditionOverallScore,
  detectVoicePresetConflicts,
  getAuditionScriptForCharacter,
  getAvailableNpcVoicePresets,
  MASCOT_AUDITION_SHORTLISTS,
  MASCOT_VOICE_CANDIDATE_PLANS,
  resolveVoiceForEpisode,
  VERIFIED_INDONESIAN_VOICE_PRESETS,
  VOICE_TTS_MODELS,
  type AuditionEvaluationScores,
} from "@/lib/voice/presets";
import type {
  NpcVoiceAssignmentRecord,
  VoiceIdentityBibleEntry,
} from "@/lib/voice/voice-service";
import type {
  AuditionSampleWithUrl,
  VoiceStudioSnapshot,
} from "@/lib/voice/voice-repository";
import {
  formatVoiceAuditionErrorMessage,
  type VoiceAuditionErrorPayload,
} from "@/lib/voice/approval-workflow";
import { VoiceApprovalWorkflowBoard } from "./VoiceApprovalWorkflowBoard";
import { ManualVoiceProviderSelector } from "./ManualVoiceProviderSelector";
import type {
  ConfiguredVoiceProviderOption,
  VoiceProviderId,
} from "@/lib/voice/manual-selection";

interface VoiceAuditionStudioProps {
  lang: UiLanguage;
  initialSnapshot: VoiceStudioSnapshot;
  projectId?: string | null;
}

type StudioTab = "audition" | "bible" | "npcs";
type CharacterTarget = MascotSlug | "npc_custom";
type ScriptMode = "shared_script" | "character_script" | "custom";

function formatIdr(amount: number): string {
  const rounded = Math.round(amount);
  return `Rp ${rounded.toLocaleString("id-ID")}`;
}

export function VoiceAuditionStudio({
  lang,
  initialSnapshot,
  projectId = null,
}: VoiceAuditionStudioProps) {
  const isId = lang === "id";
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<StudioTab>("audition");

  // Studio persisted / session state
  const [mascotBible, setMascotBible] = useState<VoiceIdentityBibleEntry[]>(
    initialSnapshot.mascotBible
  );
  const [auditions, setAuditions] = useState<AuditionSampleWithUrl[]>(
    initialSnapshot.auditions
  );
  const [npcAssignments, setNpcAssignments] = useState<NpcVoiceAssignmentRecord[]>(
    initialSnapshot.npcAssignments
  );

  // Audition Composer state
  const [targetChar, setTargetChar] = useState<CharacterTarget>("neoz");
  const [customNpcName, setCustomNpcName] = useState("Sensei Kaito");
  const [showAllNinePresets, setShowAllNinePresets] = useState(false);
  const [selectedVoiceId, setSelectedVoiceId] = useState<KiosApiIdIndonesianVoiceId>(
    MASCOT_AUDITION_SHORTLISTS.neoz[0]
  );
  const [selectedModelId, setSelectedModelId] = useState<KiosApiIdTtsModelId>(
    "xai/grok-tts"
  );
  const [selectedVoiceProvider, setSelectedVoiceProvider] =
    useState<VoiceProviderId>("kiosapi_id");
  const [configuredVoiceProviders, setConfiguredVoiceProviders] = useState<
    ConfiguredVoiceProviderOption[]
  >([]);
  const [verifyingVoiceProviders, setVerifyingVoiceProviders] = useState(false);

  const loadOrVerifyVoiceProviders = async (verify: boolean) => {
    setVerifyingVoiceProviders(true);
    try {
      const res = await fetch(
        verify ? "/api/voice/providers?verify=1" : "/api/voice/providers",
        { headers: { Accept: "application/json" }, cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        providers?: ConfiguredVoiceProviderOption[];
      };
      if (Array.isArray(data.providers)) {
        setConfiguredVoiceProviders(data.providers);
      }
    } catch {
      // Non-fatal provider fetch error
    } finally {
      setVerifyingVoiceProviders(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/voice/providers", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { providers?: ConfiguredVoiceProviderOption[] } | null) => {
        if (!cancelled && data && Array.isArray(data.providers)) {
          setConfiguredVoiceProviders(data.providers);
        }
      })
      .catch(() => {
        // Non-fatal initial provider fetch error
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [scriptMode, setScriptMode] = useState<ScriptMode>("shared_script");
  const [auditionLanguage, setAuditionLanguage] = useState<"id" | "en">("id");
  const [scriptText, setScriptText] = useState<string>(AUDITION_SCRIPTS.shared.text);
  const [speed, setSpeed] = useState<number>(1.0);
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  // Deck Filters & Evaluation editor state
  const [filterChar, setFilterChar] = useState<string>("all");
  const [filterModel, setFilterModel] = useState<string>("all");
  const [expandedEvalId, setExpandedEvalId] = useState<string | null>(null);
  const [evalDrafts, setEvalDrafts] = useState<
    Record<
      string,
      {
        scores: AuditionEvaluationScores;
        notes: string;
        decision: "pending" | "shortlisted" | "rejected";
        saving?: boolean;
      }
    >
  >({});
  const [approvalConfirmId, setApprovalConfirmId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [playbackSessions, setPlaybackSessions] = useState<
    Record<
      string,
      {
        playbackSessionId: string;
        playbackToken: string;
        blobUrl: string;
        loading?: boolean;
        completing?: boolean;
      }
    >
  >({});
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const blobUrlsRef = useRef<Record<string, string>>({});

  // Revoke all ephemeral Blob URLs cleanly on component unmount
  useEffect(() => {
    const map = blobUrlsRef.current;
    return () => {
      for (const url of Object.values(map)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // NPC Assignment Form state (NEVER auto-select a preset!)
  const [npcName, setNpcName] = useState("");
  const [npcRole, setNpcRole] = useState("supporting");
  const [npcRecurring, setNpcRecurring] = useState(true);
  const [npcModelId, setNpcModelId] = useState<KiosApiIdTtsModelId>(
    "xai/grok-tts"
  );
  const [npcVoiceId, setNpcVoiceId] = useState<KiosApiIdIndonesianVoiceId | "">("");
  const [npcFirstEp, setNpcFirstEp] = useState<number>(1);
  const [npcLastEp, setNpcLastEp] = useState<string>("");
  const [npcEmotionNotes, setNpcEmotionNotes] = useState("");
  const [savingNpc, setSavingNpc] = useState(false);

  const refreshFromDatabase = async (): Promise<VoiceStudioSnapshot | null> => {
    try {
      const res = await fetch("/api/voice/auditions", {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return null;
      const fresh = (await res.json()) as VoiceStudioSnapshot;
      if (Array.isArray(fresh.mascotBible)) {
        setMascotBible(fresh.mascotBible);
      }
      if (Array.isArray(fresh.auditions)) {
        setAuditions(fresh.auditions);
      }
      if (Array.isArray(fresh.npcAssignments)) {
        setNpcAssignments(fresh.npcAssignments);
      }
      startTransition(() => {
        router.refresh();
      });
      return fresh;
    } catch {
      return null;
    }
  };

  // Episode voice resolver test state
  const [lookupSpeaker, setLookupSpeaker] = useState("Neoz");
  const [lookupEpisode, setLookupEpisode] = useState<number>(1);

  const lockedMascotCount = useMemo(
    () => mascotBible.filter((m) => m.isLocked && m.approvedVoiceId).length,
    [mascotBible]
  );

  const lockedMainVoiceIds = useMemo(
    () =>
      mascotBible
        .filter((m) => m.isLocked && m.approvedVoiceId)
        .map((m) => m.approvedVoiceId as KiosApiIdIndonesianVoiceId),
    [mascotBible]
  );

  const availableNpcPresets = useMemo(
    () => getAvailableNpcVoicePresets(lockedMainVoiceIds),
    [lockedMainVoiceIds]
  );

  const deferredScriptText = useDeferredValue(scriptText);
  const deferredLookupSpeaker = useDeferredValue(lookupSpeaker);

  const liveCostGrok = useMemo(
    () =>
      calculateKiosApiIdTtsCostIdr({
        inputChars: deferredScriptText.trim().length,
        modelId: "xai/grok-tts",
      }),
    [deferredScriptText]
  );

  const grokThreeMascotEstimate = useMemo(
    () =>
      calculateKiosApiIdTtsCostIdr({
        inputChars:
          AUDITION_SCRIPTS.neoz.text.length +
          AUDITION_SCRIPTS.vara.text.length +
          AUDITION_SCRIPTS.yuji.text.length,
        modelId: "xai/grok-tts",
      }),
    []
  );

  const totalActualIdr = useMemo(
    () => Math.round(auditions.reduce((s, a) => s + a.actualCostIdr, 0) * 100) / 100,
    [auditions]
  );

  const totalEstimatedIdr = useMemo(
    () => Math.round(auditions.reduce((s, a) => s + a.estimatedCostIdr, 0) * 100) / 100,
    [auditions]
  );

  const activeShortlist = useMemo(() => {
    if (targetChar === "npc_custom") return [] as readonly KiosApiIdIndonesianVoiceId[];
    return MASCOT_AUDITION_SHORTLISTS[targetChar];
  }, [targetChar]);

  const visiblePresets = useMemo(() => {
    if (targetChar === "npc_custom" || showAllNinePresets) {
      return VERIFIED_INDONESIAN_VOICE_PRESETS;
    }
    return VERIFIED_INDONESIAN_VOICE_PRESETS.filter((p) =>
      activeShortlist.includes(p.id)
    );
  }, [targetChar, showAllNinePresets, activeShortlist]);

  const filteredAuditions = useMemo(() => {
    return auditions.filter((item) => {
      if (filterChar !== "all" && item.characterSlug !== filterChar) return false;
      if (filterModel !== "all" && item.modelId !== filterModel) return false;
      return true;
    });
  }, [auditions, filterChar, filterModel]);

  // Identify Turbo vs HD comparison pairs (same characterSlug + same voiceId)
  const turboVsHdPairs = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        characterName: string;
        voiceId: KiosApiIdIndonesianVoiceId;
        turbo?: AuditionSampleWithUrl;
        hd?: AuditionSampleWithUrl;
      }
    >();
    for (const a of auditions) {
      const key = `${a.characterSlug}::${a.voiceId}`;
      const existing = groups.get(key) ?? {
        key,
        characterName: a.characterName,
        voiceId: a.voiceId,
      };
      if (a.modelId === "minimax/speech-2.8-turbo" && !existing.turbo) {
        existing.turbo = a;
      }
      if (a.modelId === "minimax/speech-2.8-hd" && !existing.hd) {
        existing.hd = a;
      }
      groups.set(key, existing);
    }
    return Array.from(groups.values()).filter((g) => g.turbo && g.hd);
  }, [auditions]);

  const resolvedLookup = useMemo(
    () =>
      resolveVoiceForEpisode({
        speakerName: deferredLookupSpeaker,
        episodeNumber: Math.max(1, lookupEpisode || 1),
        mascotBible,
        npcAssignments,
      }),
    [deferredLookupSpeaker, lookupEpisode, mascotBible, npcAssignments]
  );

  const handleSelectCharacter = (next: CharacterTarget) => {
    setTargetChar(next);
    if (next !== "npc_custom") {
      const shortlist = MASCOT_AUDITION_SHORTLISTS[next];
      setSelectedVoiceId(shortlist[0]);
      if (scriptMode !== "custom") {
        setScriptText(getAuditionScriptForCharacter(next, scriptMode, auditionLanguage));
      }
    } else if (scriptMode === "character_script") {
      setScriptMode("shared_script");
      setScriptText(getAuditionScriptForCharacter("shared", "shared_script", auditionLanguage));
    }
  };

  const handleSelectScriptMode = (nextMode: ScriptMode) => {
    setScriptMode(nextMode);
    if (nextMode === "shared_script") {
      setScriptText(getAuditionScriptForCharacter("shared", "shared_script", auditionLanguage));
    } else if (nextMode === "character_script") {
      setScriptText(getAuditionScriptForCharacter(targetChar, "character_script", auditionLanguage));
    }
  };

  const handleSelectAuditionLanguage = (nextLang: "id" | "en") => {
    setAuditionLanguage(nextLang);
    if (scriptMode !== "custom") {
      setScriptText(
        getAuditionScriptForCharacter(
          targetChar === "npc_custom" ? "shared" : targetChar,
          scriptMode,
          nextLang
        )
      );
    }
  };

  const runAuditionForModel = async (
    modelId: KiosApiIdTtsModelId,
    executionMode: "mock_preview" | "live_paid" = "mock_preview"
  ) => {
    const slug =
      targetChar === "npc_custom"
        ? customNpcName
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_") || "npc_audition"
        : targetChar;
    const name =
      targetChar === "npc_custom"
        ? customNpcName.trim() || "NPC Audition"
        : OFFICIAL_MASCOTS.find((m) => m.slug === targetChar)?.name ?? targetChar;

    const res = await fetch("/api/voice/auditions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        characterSlug: slug,
        characterName: name,
        provider: selectedVoiceProvider,
        voiceId: selectedVoiceId,
        modelId,
        sampleType: scriptMode,
        scriptText: scriptText.trim(),
        language: auditionLanguage,
        speed,
        executionMode,
      }),
    });

    const data = (await res.json()) as VoiceAuditionErrorPayload & {
      audition?: AuditionSampleWithUrl;
      persistedToDb?: boolean;
      uploadedToPrivateStorage?: boolean;
    };

    if (!res.ok || !data.audition) {
      throw new Error(formatVoiceAuditionErrorMessage(data, res.status, lang));
    }

    return data;
  };

  const runMockAuditionForModel = (modelId: KiosApiIdTtsModelId) =>
    runAuditionForModel(modelId, "mock_preview");

  const handleGenerateLivePaidSample = async () => {
    if (!initialSnapshot.paidVoiceGenerationEnabled) return;
    if (scriptText.trim().length < 5) {
      setStatusMessage({
        tone: "error",
        text: isId
          ? "Naskah audisi minimal 5 karakter."
          : "Audition script must be at least 5 characters.",
      });
      return;
    }

    setIsGenerating(true);
    setStatusMessage(null);
    try {
      const res = await runAuditionForModel(selectedModelId, "live_paid");
      setAuditions((prev) => [res.audition!, ...prev]);
      setStatusMessage({
        tone: "success",
        text: isId
          ? `Live MP3 Kiosapi.id (${selectedModelId} · ${selectedVoiceId}) berhasil dibuat & tersimpan ke private storage (biaya ${formatIdr(res.audition!.actualCostIdr)}). Putar sampai selesai lalu evaluasi untuk mengunci Voice ID.`
          : `Live Kiosapi.id MP3 (${selectedModelId} · ${selectedVoiceId}) generated & saved to private storage (cost ${formatIdr(res.audition!.actualCostIdr)}). Play completely and evaluate to lock the Voice ID.`,
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text:
          err instanceof Error ? err.message : "Failed to generate live Kiosapi.id voice audition",
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGenerateMockSample = async () => {
    if (scriptText.trim().length < 5) {
      setStatusMessage({
        tone: "error",
        text: isId
          ? "Naskah audisi minimal 5 karakter."
          : "Audition script must be at least 5 characters.",
      });
      return;
    }

    setIsGenerating(true);
    setStatusMessage(null);
    try {
      const res = await runMockAuditionForModel(selectedModelId);
      setAuditions((prev) => [res.audition!, ...prev]);
      setStatusMessage({
        tone: res.persistedToDb ? "success" : "warning",
        text: res.persistedToDb
          ? isId
            ? `Mock Preview (Rp 0) dibuat & tersimpan ke Supabase private storage (${res.uploadedToPrivateStorage ? "server-verified playback aktif" : "inline fallback"}).`
            : `Mock Preview (Rp 0) generated & persisted to Supabase.`
          : isId
            ? "Mock Preview (Rp 0) siap diputar di sesi ini. Jalankan SQL migrasi terbaru untuk persistensi DB & private bucket."
            : "Mock Preview (Rp 0) ready to play in session. Apply latest SQL migration for DB & private Storage persistence.",
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to generate mock audition",
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleStartVerifiedPlayback = async (auditionId: string) => {
    setPlaybackSessions((prev) => ({
      ...prev,
      [auditionId]: {
        playbackSessionId: prev[auditionId]?.playbackSessionId ?? "",
        playbackToken: prev[auditionId]?.playbackToken ?? "",
        blobUrl: prev[auditionId]?.blobUrl ?? "",
        loading: true,
      },
    }));
    setStatusMessage(null);
    try {
      // 1. Initialize server-side playback session (returns 256-bit token + clean URL without query params)
      const res = await fetch(
        `/api/voice/auditions/${encodeURIComponent(auditionId)}/playback`,
        {
          method: "POST",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          headers: { Accept: "application/json" },
        }
      );
      const data = (await res.json()) as {
        playbackSessionId?: string;
        playbackToken?: string;
        audioEndpointUrl?: string;
        error?: string;
      };
      if (
        !res.ok ||
        !data.playbackSessionId ||
        !data.playbackToken ||
        !data.audioEndpointUrl
      ) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      // 2. Fetch private audio bytes via HTTP headers ONLY (never token in query string) -> ephemeral Blob URL
      const audioRes = await fetch(data.audioEndpointUrl, {
        method: "GET",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: {
          "X-SHAA-Playback-Session": data.playbackSessionId,
          "X-SHAA-Playback-Token": data.playbackToken,
        },
      });
      if (!audioRes.ok) {
        const errBody = (await audioRes.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(errBody?.error ?? `HTTP ${audioRes.status}`);
      }

      const serverAccessedAt =
        audioRes.headers.get("X-SHAA-Audio-Accessed-At") ?? new Date().toISOString();
      const blob = await audioRes.blob();
      const nextBlobUrl = URL.createObjectURL(blob);

      // Revoke any prior Blob URL for this audition before storing the new one
      const prevBlobUrl = blobUrlsRef.current[auditionId];
      if (prevBlobUrl) {
        URL.revokeObjectURL(prevBlobUrl);
      }
      blobUrlsRef.current[auditionId] = nextBlobUrl;

      setPlaybackSessions((prev) => ({
        ...prev,
        [auditionId]: {
          playbackSessionId: data.playbackSessionId!,
          playbackToken: data.playbackToken!,
          blobUrl: nextBlobUrl,
          loading: false,
        },
      }));

      // Record server-attested `audio_accessed_at` ONLY (playback NOT yet completed until `ended`)
      setAuditions((prev) =>
        prev.map((item) =>
          item.id === auditionId && !item.audioAccessedAt
            ? { ...item, audioAccessedAt: serverAccessedAt }
            : item
        )
      );
    } catch (err) {
      setPlaybackSessions((prev) => {
        const next = { ...prev };
        delete next[auditionId];
        return next;
      });
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to initialize playback session",
      });
    }
  };

  const handlePlaybackEnded = async (auditionId: string) => {
    const session = playbackSessions[auditionId];
    if (!session?.playbackSessionId || !session.playbackToken || session.completing) {
      return;
    }

    setPlaybackSessions((prev) => ({
      ...prev,
      [auditionId]: { ...session, completing: true },
    }));

    try {
      const res = await fetch(
        `/api/voice/auditions/${encodeURIComponent(auditionId)}/playback/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            playbackSessionId: session.playbackSessionId,
            playbackToken: session.playbackToken,
          }),
        }
      );
      const data = (await res.json()) as {
        audioAccessedAt?: string;
        playbackCompletedAt?: string;
        listenedAt?: string;
        error?: string;
      };
      if (!res.ok || !data.playbackCompletedAt) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setAuditions((prev) =>
        prev.map((item) =>
          item.id === auditionId
            ? {
                ...item,
                audioAccessedAt: data.audioAccessedAt ?? item.audioAccessedAt,
                playbackCompletedAt: data.playbackCompletedAt ?? item.playbackCompletedAt,
                listenedAt: data.listenedAt ?? data.playbackCompletedAt ?? item.listenedAt,
              }
            : item
        )
      );
    } catch (err) {
      setStatusMessage({
        tone: "warning",
        text:
          err instanceof Error
            ? err.message
            : isId
              ? "Server belum dapat memverifikasi penyelesaian pemutaran."
              : "Server could not verify playback completion yet.",
      });
    } finally {
      setPlaybackSessions((prev) => ({
        ...prev,
        [auditionId]: { ...session, completing: false },
      }));
    }
  };

  const handleReplay = (auditionId: string) => {
    const el = audioRefs.current[auditionId];
    if (!el) return;
    el.currentTime = 0;
    void el.play().catch(() => {});
  };

  const openEvaluationEditor = (item: AuditionSampleWithUrl) => {
    if (expandedEvalId === item.id) {
      setExpandedEvalId(null);
      return;
    }
    setEvalDrafts((prev) => ({
      ...prev,
      [item.id]: prev[item.id] ?? {
        scores: { ...item.evaluationScores },
        notes: item.evaluationNotes,
        decision:
          item.ownerDecision === "approved" ? "shortlisted" : item.ownerDecision,
      },
    }));
    setExpandedEvalId(item.id);
  };

  const handleSaveEvaluation = async (auditionId: string) => {
    const draft = evalDrafts[auditionId];
    if (!draft) return;

    setEvalDrafts((prev) => ({
      ...prev,
      [auditionId]: { ...draft, saving: true },
    }));
    setStatusMessage(null);

    try {
      const res = await fetch(`/api/voice/auditions/${auditionId}/evaluate`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          scores: draft.scores,
          notes: draft.notes,
          decision: draft.decision,
        }),
      });
      const data = (await res.json()) as {
        evaluationScores?: AuditionEvaluationScores;
        overallScore?: number | null;
        evaluationNotes?: string;
        ownerDecision?: "pending" | "shortlisted" | "rejected";
        persistedToDb?: boolean;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      setAuditions((prev) =>
        prev.map((item) =>
          item.id === auditionId
            ? {
                ...item,
                evaluationScores: data.evaluationScores ?? draft.scores,
                overallScore:
                  data.overallScore ?? computeAuditionOverallScore(draft.scores),
                evaluationNotes: data.evaluationNotes ?? draft.notes,
                ownerDecision: data.ownerDecision ?? draft.decision,
              }
            : item
        )
      );
      setStatusMessage({
        tone: "success",
        text: isId
          ? `Penilaian 7 kriteria disimpan (${data.overallScore ?? "—"} / 5.00).`
          : `7-criteria evaluation saved (${data.overallScore ?? "—"} / 5.00).`,
      });
      setExpandedEvalId(null);
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to save evaluation",
      });
    } finally {
      setEvalDrafts((prev) => ({
        ...prev,
        [auditionId]: { ...draft, saving: false },
      }));
    }
  };

  const handleApproveAndLockMascot = async (item: AuditionSampleWithUrl) => {
    if (
      item.characterSlug !== "neoz" &&
      item.characterSlug !== "vara" &&
      item.characterSlug !== "yuji"
    ) {
      return;
    }

    setApprovingId(item.id);
    setStatusMessage(null);
    try {
      const clampedApprovedSpeed = clampExpressiveSpeed(
        typeof item.speed === "number" && Number.isFinite(item.speed)
          ? item.speed
          : getCharacterBaselineSpeed(item.characterSlug)
      );
      const res = await fetch("/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          targetMascot: item.characterSlug,
          auditionId: item.id,
          candidateVoiceId: item.voiceId,
          candidateModelId: item.modelId,
          ownerExplicitlyApproved: true,
          approvedSpeed: clampedApprovedSpeed,
          ...(projectId ? { projectId } : {}),
          requireUnlocked: true,
        }),
      });
      const data = (await res.json()) as {
        entry?: VoiceIdentityBibleEntry;
        verifiedFromDb?: boolean;
        error?: string;
      };
      if (!res.ok || !data.entry || !data.verifiedFromDb) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      // Mandatory DB re-read instead of trusting click/local state alone
      const fresh = await refreshFromDatabase();
      const verifiedEntry =
        fresh?.mascotBible.find((b) => b.characterSlug === data.entry!.characterSlug) ??
        null;
      if (!verifiedEntry?.isLocked || verifiedEntry.approvedStatus !== "approved") {
        throw new Error(
          isId
            ? "Verifikasi ulang dari Supabase gagal mengonfirmasi status Approved & Locked."
            : "Re-reading Supabase did not confirm Approved & Locked state."
        );
      }

      setApprovalConfirmId(null);
      setStatusMessage({
        tone: "success",
        text: isId
          ? `Voice ID berhasil disetujui dan dikunci (${verifiedEntry.approvedVoiceId} · ${verifiedEntry.characterName} · v${verifiedEntry.voiceVersion}).`
          : `Voice ID approved and locked (${verifiedEntry.approvedVoiceId} · ${verifiedEntry.characterName} · v${verifiedEntry.voiceVersion}).`,
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text:
          err instanceof Error
            ? isId
              ? `Gagal menyimpan persetujuan. Silakan coba lagi. (${err.message})`
              : `Failed to save approval. Please try again. (${err.message})`
            : isId
              ? "Gagal menyimpan persetujuan. Silakan coba lagi."
              : "Failed to save approval. Please try again.",
      });
    } finally {
      setApprovingId(null);
    }
  };

  const handleCreateNpcAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (npcName.trim().length < 2) {
      setStatusMessage({
        tone: "error",
        text: isId ? "Nama NPC minimal 2 karakter." : "NPC name must be at least 2 characters.",
      });
      return;
    }
    if (!npcVoiceId) {
      setStatusMessage({
        tone: "error",
        text: isId
          ? "Pilih preset suara NPC secara eksplisit (tidak ada preset otomatis)."
          : "Explicitly select a voice preset for this NPC (no automatic preset).",
      });
      return;
    }

    setSavingNpc(true);
    setStatusMessage(null);
    try {
      const parsedLastEp =
        npcLastEp.trim() !== "" ? Number.parseInt(npcLastEp.trim(), 10) : null;
      const res = await fetch("/api/voice/npcs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          npcName: npcName.trim(),
          npcRole,
          isRecurring: npcRecurring,
          modelId: npcModelId,
          voiceId: npcVoiceId,
          emotionNotes: npcEmotionNotes.trim(),
          firstEpisodeNumber: Math.max(1, npcFirstEp || 1),
          lastEpisodeNumber:
            parsedLastEp !== null && Number.isFinite(parsedLastEp)
              ? parsedLastEp
              : null,
        }),
      });
      const data = (await res.json()) as {
        assignment?: NpcVoiceAssignmentRecord;
        persistedToDb?: boolean;
        error?: string;
      };
      if (!res.ok || !data.assignment) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      setNpcAssignments((prev) => [data.assignment!, ...prev]);
      setNpcName("");
      setNpcVoiceId("");
      setNpcEmotionNotes("");
      setNpcLastEp("");
      await refreshFromDatabase();
      setStatusMessage({
        tone: data.persistedToDb ? "success" : "warning",
        text: data.persistedToDb
          ? isId
            ? `NPC '${data.assignment.npcName}' ditetapkan ke preset ${data.assignment.voiceId} untuk konsistensi lintas episode.`
            : `NPC '${data.assignment.npcName}' assigned to ${data.assignment.voiceId} for cross-episode consistency.`
          : isId
            ? `NPC '${data.assignment.npcName}' tervalidasi pada sesi ini (terapkan SQL Phase 2 untuk penyimpanan permanen Supabase).`
            : `NPC '${data.assignment.npcName}' validated in session (apply Phase 2 SQL for permanent Supabase persistence).`,
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to save NPC voice",
      });
    } finally {
      setSavingNpc(false);
    }
  };

  const handleDeleteNpc = async (id: string) => {
    try {
      await fetch(`/api/voice/npcs?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      setNpcAssignments((prev) => prev.filter((n) => n.id !== id));
    } catch {
      // Ignore transient UI error
    }
  };

  const activeMascotEntry =
    targetChar !== "npc_custom"
      ? mascotBible.find((m) => m.characterSlug === targetChar) ?? null
      : null;

  return (
    <div className="space-y-6">
      {/* Top Safety Gate & Cost Transparency Banner */}
      <section className="studio-card rounded-2xl p-5 sm:p-6 space-y-5 border border-[#E11D48]/30">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#E11D48]/15 text-[#FB7185] border border-[#E11D48]/40">
                <Mic className="h-3.5 w-3.5" />
                Kiosapi.id · Grok TTS (xai/grok-tts)
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                  initialSnapshot.paidVoiceGenerationEnabled
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                    : "bg-amber-500/15 text-[#FBBF24] border-amber-500/40"
                }`}
              >
                {initialSnapshot.paidVoiceGenerationEnabled ? (
                  <Sparkles className="h-3.5 w-3.5" />
                ) : (
                  <Lock className="h-3.5 w-3.5" />
                )}
                {initialSnapshot.paidVoiceGenerationEnabled
                  ? isId
                    ? "Live MP3 Kiosapi.id: AKTIF"
                    : "Live Kiosapi.id MP3: ENABLED"
                  : isId
                    ? "Audio Berbayar: TERKUNCI (Rp 0 terpakai)"
                    : "Paid Audio: LOCKED (Rp 0 spent)"}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  initialSnapshot.voiceTablesReady
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                    : "bg-white/[0.04] text-gray-300 border-white/15"
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                {initialSnapshot.voiceTablesReady
                  ? isId
                    ? "SQL Phase 2 Aktif · Private Storage"
                    : "Phase 2 SQL Ready · Private Storage"
                  : isId
                    ? "SQL Phase 2 Menunggu Review Pemilik"
                    : "Phase 2 SQL Awaiting Owner Review"}
              </span>
            </div>

            <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
              {isId
                ? "Voice Audition Studio & Voice Identity Bible"
                : "Voice Audition Studio & Voice Identity Bible"}
            </h2>
            <p className="text-xs sm:text-sm text-gray-400 max-w-3xl leading-relaxed">
              {isId
                ? "Provider suara utama aktif: Kiosapi.id · Grok TTS (xai/grok-tts, Rp 500/1.000 karakter) dengan 5 preset bawaan (leo, ara, rex, eve, sal) dan dukungan Bahasa Indonesia native (language: id). Nilai 7 kriteria dan kunci Voice ID Neoz, Vara, serta Yuji hanya setelah Anda mendengarkan sampel MP3 langsung."
                : "Active primary voice provider: Kiosapi.id · Grok TTS (xai/grok-tts, Rp 500/1,000 chars) with 5 built-in presets (leo, ara, rex, eve, sal) and native Indonesian support (language: id). Score 7 criteria and lock Neoz, Vara, and Yuji Voice IDs strictly after listening to real MP3 samples."}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5 shrink-0">
            <div className="rounded-xl bg-[#090A0F] border border-white/10 px-3.5 py-2.5 text-center">
              <p className="text-[10px] uppercase tracking-wider text-gray-400">
                {isId ? "Maskot Terkunci" : "Locked Mascots"}
              </p>
              <p className="text-lg font-extrabold text-white mt-0.5">
                {lockedMascotCount}/3
              </p>
            </div>
            <div className="rounded-xl bg-[#090A0F] border border-white/10 px-3.5 py-2.5 text-center">
              <p className="text-[10px] uppercase tracking-wider text-gray-400">
                {isId ? "Est. Sesi" : "Session Est."}
              </p>
              <p className="text-sm font-bold text-[#FBBF24] mt-1">
                {formatIdr(totalEstimatedIdr)}
              </p>
            </div>
            <div className="rounded-xl bg-[#090A0F] border border-white/10 px-3.5 py-2.5 text-center">
              <p className="text-[10px] uppercase tracking-wider text-gray-400">
                {isId ? "Biaya Aktual" : "Actual Spent"}
              </p>
              <p className="text-sm font-bold text-emerald-400 mt-1">
                {formatIdr(totalActualIdr)}
              </p>
            </div>
          </div>
        </div>

        {/* Transparent Grok TTS Pre-Audition IDR Plan Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-4 border-t border-white/8 text-xs">
          <div className="rounded-xl bg-[#090A0F]/90 border border-white/8 p-3.5 flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-gray-200">
                {isId ? "Provider & Model Aktif" : "Active Provider & Model"}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5 font-mono">
                Kiosapi.id · xai/grok-tts · Rp 500/1k
              </p>
            </div>
            <span className="font-mono font-bold text-emerald-300">
              {VERIFIED_INDONESIAN_VOICE_PRESETS.length} preset
            </span>
          </div>

          <div className="rounded-xl bg-[#090A0F]/90 border border-white/8 p-3.5 flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-gray-200">
                {isId ? "Audisi 3 Maskot (Neoz, Vara, Yuji)" : "3-Mascot Audition (Neoz, Vara, Yuji)"}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">
                {grokThreeMascotEstimate.inputChars.toLocaleString("id-ID")}{" "}
                {isId ? "karakter · leo, ara, rex" : "chars · leo, ara, rex"}
              </p>
            </div>
            <span className="font-mono font-bold text-[#FBBF24]">
              {formatIdr(grokThreeMascotEstimate.netIdr)}
            </span>
          </div>

          <div className="rounded-xl bg-[#090A0F]/90 border border-white/8 p-3.5 flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-gray-200">
                {isId ? "Status Audisi & Biaya Aktual" : "Audition Status & Actual Cost"}
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">
                {auditions.filter((a) => !a.isMockPreview && a.modelId === "xai/grok-tts").length}{" "}
                {isId ? "Live Grok MP3 tersimpan" : "Live Grok MP3s saved"}
              </p>
            </div>
            <span className="font-mono font-bold text-emerald-300">
              {formatIdr(totalActualIdr)}
            </span>
          </div>
        </div>
      </section>

      {/* Dedicated Per-Character Approval & Lock Workflow Board (Neoz, Vara, Yuji, NPC) */}
      <VoiceApprovalWorkflowBoard
        lang={lang}
        projectId={projectId}
        paidVoiceGenerationEnabled={initialSnapshot.paidVoiceGenerationEnabled}
        mascotBible={mascotBible}
        auditions={auditions}
        npcAssignments={npcAssignments}
        playbackSessions={playbackSessions}
        onStartVerifiedPlayback={handleStartVerifiedPlayback}
        onPlaybackEnded={handlePlaybackEnded}
        onRefreshFromDb={refreshFromDatabase}
        onDeleteNpc={handleDeleteNpc}
      />

      {/* Studio Sub-Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Voice Studio Sections"
        className="flex flex-wrap gap-2 border-b border-white/10 pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "audition"}
          onClick={() => startTransition(() => setActiveTab("audition"))}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
            activeTab === "audition"
              ? "bg-[#E11D48] text-white"
              : "bg-[#17181F] text-gray-300 hover:text-white border border-white/10"
          }`}
        >
          <Headphones className="h-4 w-4" />
          <span>{isId ? "Voice Audition Studio" : "Voice Audition Studio"}</span>
          <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/25">
            {auditions.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "bible"}
          onClick={() => startTransition(() => setActiveTab("bible"))}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
            activeTab === "bible"
              ? "bg-[#E11D48] text-white"
              : "bg-[#17181F] text-gray-300 hover:text-white border border-white/10"
          }`}
        >
          <BookOpenCheck className="h-4 w-4" />
          <span>{isId ? "Voice Identity Bible" : "Voice Identity Bible"}</span>
          <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/25">
            {lockedMascotCount}/3
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "npcs"}
          onClick={() => startTransition(() => setActiveTab("npcs"))}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
            activeTab === "npcs"
              ? "bg-[#E11D48] text-white"
              : "bg-[#17181F] text-gray-300 hover:text-white border border-white/10"
          }`}
        >
          <Users className="h-4 w-4" />
          <span>{isId ? "NPC Voice Assignment" : "NPC Voice Assignment"}</span>
          <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/25">
            {npcAssignments.length}
          </span>
        </button>
      </div>

      {/* Feedback Status Toast */}
      {statusMessage && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5 border ${
            statusMessage.tone === "success"
              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-200"
              : statusMessage.tone === "warning"
                ? "bg-amber-500/15 border-amber-500/40 text-amber-200"
                : "bg-rose-500/15 border-rose-500/40 text-rose-200"
          }`}
        >
          {statusMessage.tone === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : statusMessage.tone === "warning" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* =====================================================================
          TAB 1: VOICE AUDITION STUDIO (PRESETS, PLAYER, TURBO VS HD, SCORING)
      ===================================================================== */}
      {activeTab === "audition" && (
        <div className="space-y-6">
          <ManualVoiceProviderSelector
            lang={lang}
            providers={configuredVoiceProviders}
            selectedProvider={selectedVoiceProvider}
            selectedModelId={selectedModelId}
            onChange={(prov, modelId) => {
              setSelectedVoiceProvider(prov);
              if (
                modelId === "xai/grok-tts" ||
                modelId === "minimax/speech-2.8-turbo" ||
                modelId === "minimax/speech-2.8-hd"
              ) {
                setSelectedModelId(modelId);
                if (modelId === "xai/grok-tts") {
                  const grokValid = VERIFIED_INDONESIAN_VOICE_PRESETS.some(
                    (p) => p.id === selectedVoiceId
                  );
                  if (!grokValid) {
                    setSelectedVoiceId(
                      targetChar === "npc_custom"
                        ? VERIFIED_INDONESIAN_VOICE_PRESETS[0]!.id
                        : MASCOT_AUDITION_SHORTLISTS[targetChar][0]
                    );
                  }
                }
              }
            }}
            language={auditionLanguage}
            totalChars={scriptText.trim().length}
            personas={mascotBible.map((entry) => ({
              slug: entry.characterSlug,
              name: entry.characterName,
              approvedStatus: entry.approvedStatus,
              isLocked: entry.isLocked,
              lockedVoiceId: entry.approvedVoiceId,
              lockedProvider: "kiosapi_id",
            }))}
            onVerifyConnections={() => void loadOrVerifyVoiceProviders(true)}
            verifyingConnections={verifyingVoiceProviders}
            compact
          />
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* Left Column: Character + Preset Picker */}
            <div className="xl:col-span-7 studio-card rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-[#F59E0B]">
                  {isId ? "1. Pilih Karakter Target" : "1. Select Target Character"}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {OFFICIAL_MASCOTS.map((mascot) => {
                    const active = targetChar === mascot.slug;
                    const entry = mascotBible.find((b) => b.characterSlug === mascot.slug);
                    return (
                      <button
                        key={mascot.slug}
                        type="button"
                        onClick={() => handleSelectCharacter(mascot.slug)}
                        className={`rounded-xl px-3.5 py-3 text-left border transition-all cursor-pointer ${
                          active
                            ? "bg-[#E11D48]/18 border-[#E11D48] text-white shadow-md shadow-[#E11D48]/15"
                            : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-sm font-bold">{mascot.name}</span>
                          {entry?.isLocked ? (
                            <Lock className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Unlock className="h-3.5 w-3.5 text-amber-400" />
                          )}
                        </div>
                        <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                          {entry?.approvedVoiceId ??
                            (isId ? "Belum dikunci" : "Unlocked draft")}
                        </p>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => handleSelectCharacter("npc_custom")}
                    className={`rounded-xl px-3.5 py-3 text-left border transition-all cursor-pointer ${
                      targetChar === "npc_custom"
                        ? "bg-[#F59E0B]/18 border-[#F59E0B] text-white"
                        : "bg-[#090A0F] border-white/10 text-gray-300 hover:border-white/25"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-sm font-bold">NPC / Test</span>
                      <Users className="h-3.5 w-3.5 text-[#F59E0B]" />
                    </div>
                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                      {isId ? "Semua 5 preset Grok" : "All 5 Grok presets"}
                    </p>
                  </button>
                </div>

                {targetChar === "npc_custom" && (
                  <input
                    type="text"
                    value={customNpcName}
                    onChange={(e) => setCustomNpcName(e.target.value)}
                    placeholder={isId ? "Nama NPC untuk audisi..." : "NPC name for audition..."}
                    className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#F59E0B]"
                  />
                )}

                {activeMascotEntry && (
                  <div className="rounded-xl bg-[#090A0F]/90 border border-white/8 p-3.5 text-xs space-y-1">
                    <p className="text-gray-200">
                      <span className="font-semibold text-emerald-400">
                        {isId ? "Arah Suara:" : "Desired Voice:"}
                      </span>{" "}
                      {activeMascotEntry.personalityProfile.desiredVoice}
                    </p>
                    <p className="text-gray-400">
                      <span className="font-semibold text-rose-400">
                        {isId ? "Hindari:" : "Avoid:"}
                      </span>{" "}
                      {activeMascotEntry.personalityProfile.avoid}
                    </p>
                  </div>
                )}
              </div>

              {/* Verified Indonesian Presets Picker */}
              <div className="space-y-3 pt-2 border-t border-white/8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-[#F59E0B]">
                      {isId
                        ? "2. Pilih Preset Suara Grok TTS (5 Terverifikasi)"
                        : "2. Select Verified Grok TTS Preset (5 Official)"}
                    </p>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      {targetChar !== "npc_custom" && !showAllNinePresets
                        ? isId
                          ? `Menampilkan shortlist Grok TTS untuk ${targetChar.toUpperCase()}.`
                          : `Showing Grok TTS shortlist presets for ${targetChar.toUpperCase()}.`
                        : isId
                          ? "Menampilkan seluruh 5 preset bawaan Grok TTS (leo, ara, rex, eve, sal) via Kiosapi.id."
                          : "Showing all 5 built-in Grok TTS presets (leo, ara, rex, eve, sal) via Kiosapi.id."}
                    </p>
                  </div>

                  {targetChar !== "npc_custom" && (
                    <button
                      type="button"
                      onClick={() => setShowAllNinePresets((v) => !v)}
                      className="text-[11px] font-semibold px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-gray-200 cursor-pointer"
                    >
                      {showAllNinePresets
                        ? isId
                          ? "Tampilkan Shortlist"
                          : "Show Shortlist"
                        : isId
                          ? "Lihat Semua 5 Preset"
                          : "Show All 5 Presets"}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {visiblePresets.map((preset) => {
                    const selected = selectedVoiceId === preset.id;
                    const isShortlisted = activeShortlist.includes(preset.id);
                    const lockedOwner = mascotBible.find(
                      (m) => m.isLocked && m.approvedVoiceId === preset.id
                    );

                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSelectedVoiceId(preset.id)}
                        className={`rounded-xl p-3 text-left border transition-all cursor-pointer space-y-1.5 ${
                          selected
                            ? "bg-[#E11D48]/15 border-[#E11D48] ring-1 ring-[#E11D48]/50"
                            : "bg-[#090A0F] border-white/10 hover:border-white/25"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-bold text-white truncate">
                            {preset.displayName}
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase ${
                              preset.gender === "female"
                                ? "bg-pink-500/15 text-pink-300"
                                : "bg-sky-500/15 text-sky-300"
                            }`}
                          >
                            {preset.gender === "female"
                              ? isId
                                ? "Wanita"
                                : "Female"
                              : isId
                                ? "Pria"
                                : "Male"}
                          </span>
                        </div>
                        <p className="font-mono text-[10px] text-gray-400 truncate">
                          {preset.id}
                        </p>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {isShortlisted && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/30 font-semibold">
                              Shortlist
                            </span>
                          )}
                          {preset.isDefault && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-gray-300">
                              Default ID
                            </span>
                          )}
                          {lockedOwner && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                              Locked: {lockedOwner.characterName}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Column: Active Grok TTS Model, Script, Live IDR Cost & Action Controls */}
            <div className="xl:col-span-5 studio-card rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-[#F59E0B]">
                  {isId ? "3. Model Suara Aktif (Grok TTS)" : "3. Active Voice Model (Grok TTS)"}
                </p>
                <div className="grid grid-cols-1 gap-2.5">
                  {VOICE_TTS_MODELS.map((model) => {
                    const active = selectedModelId === model.id;
                    return (
                      <button
                        key={model.id}
                        type="button"
                        onClick={() => setSelectedModelId(model.id)}
                        className={`rounded-xl p-3.5 text-left border transition-all cursor-pointer space-y-1 ${
                          active
                            ? "bg-[#E11D48]/15 border-[#E11D48]"
                            : "bg-[#090A0F] border-white/10 hover:border-white/25"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-white">
                            {model.label}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold bg-emerald-500/15 text-emerald-300">
                            {isId ? "Utama Aktif" : "Active Primary"}
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-[#FBBF24]">
                          {formatIdr(model.priceIdrPer1kChars)} / 1.000 {isId ? "kar" : "chars"}
                        </p>
                        <p className="text-[11px] text-gray-400 leading-snug">
                          {isId ? model.description.id : model.description.en}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Script Template & Speed */}
              <div className="space-y-2.5 pt-2 border-t border-white/8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#F59E0B]">
                    {isId ? "4. Naskah Audisi & Kecepatan" : "4. Audition Script & Speed"}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(["id", "en"] as const).map((langOpt) => (
                      <button
                        key={langOpt}
                        type="button"
                        onClick={() => handleSelectAuditionLanguage(langOpt)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-mono font-semibold cursor-pointer ${
                          auditionLanguage === langOpt
                            ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                            : "bg-[#090A0F] text-gray-400 border border-white/10"
                        }`}
                      >
                        {langOpt === "id" ? "id-ID" : "en-US"}
                      </button>
                    ))}
                    {(
                      [
                        {
                          key: "shared_script",
                          label: isId ? "Umum" : "Shared",
                        },
                        {
                          key: "character_script",
                          label: isId ? "Karakter" : "Character",
                        },
                        { key: "custom", label: isId ? "Kustom" : "Custom" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={
                          opt.key === "character_script" && targetChar === "npc_custom"
                        }
                        onClick={() => handleSelectScriptMode(opt.key)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${
                          scriptMode === opt.key
                            ? "bg-[#F59E0B] text-black"
                            : "bg-[#090A0F] text-gray-300 border border-white/10"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {auditionLanguage === "en" && (
                  <p className="rounded-lg bg-[#090A0F] border border-[#F59E0B]/30 px-3 py-2 text-[11px] text-[#FDE68A] leading-relaxed">
                    {
                      checkBilingualVoiceConsistency({
                        characterSlug: targetChar,
                        voiceId: selectedVoiceId,
                        hasEnglishAuditionApproved: auditions.some(
                          (a) =>
                            a.characterSlug === targetChar &&
                            a.voiceId === selectedVoiceId &&
                            a.language === "en" &&
                            !a.isMockPreview &&
                            a.provider === "kiosapi_id" &&
                            Boolean(a.playbackCompletedAt && a.listenedAt)
                        ),
                      }).disclosure
                    }
                  </p>
                )}

                <textarea
                  rows={4}
                  value={scriptText}
                  onChange={(e) => {
                    setScriptText(e.target.value);
                    setScriptMode("custom");
                  }}
                  className="w-full rounded-xl bg-[#090A0F] border border-white/15 p-3 text-xs sm:text-sm text-gray-100 leading-relaxed focus:outline-none focus:border-[#E11D48]"
                />

                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <label className="flex items-center gap-2 text-gray-300">
                    <span>{isId ? "Kecepatan:" : "Speed:"}</span>
                    <input
                      type="range"
                      min={EXPRESSIVE_SPEED_MIN}
                      max={EXPRESSIVE_SPEED_MAX}
                      step={0.01}
                      value={speed}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                      className="accent-[#E11D48] w-24"
                    />
                    <span className="font-mono text-white font-semibold">
                      {speed.toFixed(2)}x
                    </span>
                  </label>
                  <span className="font-mono text-[11px] text-gray-400">
                    {scriptText.trim().length} {isId ? "karakter" : "chars"}
                  </span>
                </div>

                {/* Live Cost Estimator */}
                <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-gray-300">
                    <Coins className="h-4 w-4 text-[#F59E0B] shrink-0" />
                    <span>
                      {isId ? "Estimasi jika Live MP3:" : "Live MP3 Cost Est.:"}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] flex items-center gap-3">
                    <span className="text-emerald-300">
                      Grok TTS (xai/grok-tts): {formatIdr(liveCostGrok.netIdr)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-2 border-t border-white/8">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => handleGenerateMockSample()}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-3 text-xs font-bold text-white shadow-lg shadow-[#E11D48]/25 transition-all cursor-pointer"
                >
                  <Play className="h-4 w-4" />
                  <span>
                    {isGenerating
                      ? isId
                        ? "Memproses..."
                        : "Generating..."
                      : isId
                        ? "Generate Mock Preview (Rp 0)"
                        : "Generate Mock Preview (Rp 0)"}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!initialSnapshot.paidVoiceGenerationEnabled || isGenerating}
                  onClick={() => void handleGenerateLivePaidSample()}
                  title={
                    initialSnapshot.paidVoiceGenerationEnabled
                      ? isId
                        ? "Generate sampel MP3 asli via Kiosapi.id · Grok TTS (xai/grok-tts) menggunakan saldo IDR owner."
                        : "Generate a real MP3 sample via Kiosapi.id · Grok TTS (xai/grok-tts) using owner IDR balance."
                      : isId
                        ? "Dinonaktifkan hingga pemilik proyek mengaktifkan SHAA_ENABLE_PAID_VOICE_GENERATION=true."
                        : "Disabled until studio owner enables SHAA_ENABLE_PAID_VOICE_GENERATION=true."
                  }
                  className={
                    initialSnapshot.paidVoiceGenerationEnabled
                      ? "w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/45 disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-emerald-300 transition-all cursor-pointer"
                      : "w-full inline-flex items-center justify-center gap-2 rounded-xl bg-white/[0.03] border border-white/10 px-4 py-2.5 text-xs font-semibold text-gray-500 cursor-not-allowed"
                  }
                >
                  {initialSnapshot.paidVoiceGenerationEnabled ? (
                    <Sparkles className="h-3.5 w-3.5" />
                  ) : (
                    <Lock className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {initialSnapshot.paidVoiceGenerationEnabled
                      ? isId
                        ? `Generate Live MP3 via Kiosapi.id (${selectedModelId})`
                        : `Generate Live MP3 via Kiosapi.id (${selectedModelId})`
                      : isId
                        ? "Generate Live MP3 via Kiosapi.id — Terkunci (Menunggu Persetujuan Pemilik)"
                        : "Generate Live MP3 via Kiosapi.id — Locked (Awaiting Owner Approval)"}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Turbo vs HD Side-by-Side Comparison Deck (auto-populates when matching pairs exist) */}
          {turboVsHdPairs.length > 0 && (
            <section className="studio-card rounded-2xl p-5 sm:p-6 space-y-4 border border-[#F59E0B]/30">
              <div className="flex items-center gap-2.5">
                <Sparkles className="h-4 w-4 text-[#F59E0B]" />
                <h3 className="text-base font-bold text-white">
                  {isId
                    ? "Perbandingan Langsung Turbo vs HD"
                    : "Turbo vs HD Side-by-Side Comparison"}
                </h3>
              </div>

              <div className="space-y-3">
                {turboVsHdPairs.map((pair) => (
                  <div
                    key={pair.key}
                    className="rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-white">
                          {pair.characterName}
                        </span>
                        <span className="font-mono text-xs text-[#FBBF24]">
                          {pair.voiceId}
                        </span>
                      </div>
                      <span className="text-[11px] text-gray-400">
                        {isId
                          ? "Selisih tarif live: Rp 1.500 / 1.000 karakter"
                          : "Live rate delta: Rp 1,500 / 1,000 chars"}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        { label: "Speech 2.8 Turbo (Primary)", sample: pair.turbo },
                        { label: "Speech 2.8 HD (Comparison)", sample: pair.hd },
                      ].map(
                        ({ label, sample }) =>
                          sample && (
                            <div
                              key={sample.id}
                              className="rounded-xl bg-[#17181F] border border-white/8 p-3 space-y-2"
                            >
                              <div className="flex items-center justify-between text-xs">
                                <span className="font-bold text-white">{label}</span>
                                <span className="font-mono text-[11px] text-gray-300">
                                  Est {formatIdr(sample.estimatedCostIdr)} · Act{" "}
                                  {formatIdr(sample.actualCostIdr)}
                                </span>
                              </div>
                              {(() => {
                                const activeSession = playbackSessions[sample.id];
                                const pairSrc =
                                  activeSession?.blobUrl ?? sample.audioDataUrl ?? null;
                                if (pairSrc) {
                                  return (
                                    <audio
                                      controls
                                      preload="metadata"
                                      src={pairSrc}
                                      onEnded={() => handlePlaybackEnded(sample.id)}
                                      className="w-full h-9"
                                    />
                                  );
                                }
                                if (sample.hasPrivateAudio) {
                                  return (
                                    <button
                                      type="button"
                                      disabled={activeSession?.loading}
                                      onClick={() => handleStartVerifiedPlayback(sample.id)}
                                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#E11D48]/20 hover:bg-[#E11D48]/30 border border-[#E11D48]/40 px-3 py-2 text-xs font-semibold text-white cursor-pointer"
                                    >
                                      <Play className="h-3.5 w-3.5" />
                                      <span>
                                        {activeSession?.loading
                                          ? "..."
                                          : isId
                                            ? "Muat Sesi Audio Terverifikasi"
                                            : "Load Verified Audio Session"}
                                      </span>
                                    </button>
                                  );
                                }
                                return null;
                              })()}
                            </div>
                          )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Recorded Auditions Deck & 7-Criteria Evaluation */}
          <section className="studio-card rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Volume2 className="h-4 w-4 text-[#E11D48]" />
                  <span>
                    {isId
                      ? `Sampel Audisi & Penilaian (${filteredAuditions.length})`
                      : `Audition Samples & Scoring (${filteredAuditions.length})`}
                  </span>
                </h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  {isId
                    ? "Putar sampel melalui audio player, nilai 7 kriteria, dan simpan catatan sebelum mengambil keputusan."
                    : "Listen via the audio player, rate all 7 criteria, and record notes before making any voice decision."}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <select
                  aria-label="Filter character"
                  value={filterChar}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    startTransition(() => setFilterChar(nextVal));
                  }}
                  className="rounded-lg bg-[#090A0F] border border-white/15 px-3 py-1.5 text-xs text-gray-200"
                >
                  <option value="all">{isId ? "Semua Karakter" : "All Characters"}</option>
                  <option value="neoz">Neoz</option>
                  <option value="vara">Vara</option>
                  <option value="yuji">Yuji</option>
                </select>
                <select
                  aria-label="Filter model"
                  value={filterModel}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    startTransition(() => setFilterModel(nextVal));
                  }}
                  className="rounded-lg bg-[#090A0F] border border-white/15 px-3 py-1.5 text-xs text-gray-200"
                >
                  <option value="all">{isId ? "Semua Model" : "All Models"}</option>
                  <option value="xai/grok-tts">Grok TTS (xai/grok-tts)</option>
                  <option value="minimax/speech-2.8-turbo">Legacy Turbo</option>
                  <option value="minimax/speech-2.8-hd">Legacy HD</option>
                </select>
              </div>
            </div>

            {filteredAuditions.length === 0 ? (
              <div className="rounded-xl bg-[#090A0F]/80 border border-dashed border-white/15 p-8 text-center space-y-2">
                <Headphones className="h-8 w-8 text-gray-500 mx-auto" />
                <p className="text-sm font-semibold text-gray-300">
                  {isId
                    ? "Belum ada sampel audisi tercatat."
                    : "No audition samples recorded yet."}
                </p>
                <p className="text-xs text-gray-500 max-w-md mx-auto">
                  {isId
                    ? "Klik 'Generate Mock Preview (Rp 0)' atau 'Generate Live MP3 via Kiosapi.id (xai/grok-tts)' di atas untuk menguji audio player, penilaian 7 kriteria, dan alur review."
                    : "Click 'Generate Mock Preview (Rp 0)' or 'Generate Live MP3 via Kiosapi.id (xai/grok-tts)' above to test the audio player, 7-criteria evaluation, and review workflow."}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredAuditions.map((item) => {
                  const activeSession = playbackSessions[item.id];
                  const audioSrc =
                    activeSession?.blobUrl ?? item.audioDataUrl ?? null;
                  const isMascot =
                    item.characterSlug === "neoz" ||
                    item.characterSlug === "vara" ||
                    item.characterSlug === "yuji";
                  const playbackVerifiedCompleted = Boolean(
                    item.audioAccessedAt && item.playbackCompletedAt && item.listenedAt
                  );
                  const canApprove =
                    isMascot && !item.isMockPreview && playbackVerifiedCompleted;
                  const draft = evalDrafts[item.id];
                  const isEvalOpen = expandedEvalId === item.id;

                  return (
                    <article
                      key={item.id}
                      className="studio-list-item rounded-xl bg-[#090A0F] border border-white/10 p-4 space-y-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-extrabold text-white">
                              {item.characterName}
                            </span>
                            <span className="font-mono text-xs px-2 py-0.5 rounded bg-white/[0.06] text-[#FBBF24]">
                              {item.voiceId}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase ${
                                item.modelId === "xai/grok-tts"
                                  ? "bg-emerald-500/20 text-emerald-300"
                                  : item.modelId.includes("hd")
                                    ? "bg-amber-500/20 text-amber-300"
                                    : "bg-sky-500/20 text-sky-300"
                              }`}
                            >
                              {item.modelId === "xai/grok-tts"
                                ? "Grok TTS"
                                : item.modelId.includes("hd")
                                  ? "Legacy HD"
                                  : "Legacy Turbo"}
                            </span>
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                                item.isMockPreview
                                  ? "bg-purple-500/20 text-purple-200"
                                  : "bg-emerald-500/20 text-emerald-300"
                              }`}
                            >
                              {item.isMockPreview
                                ? "Mock Preview · Rp 0"
                                : "Live MP3 · Kiosapi.id"}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded bg-white/[0.04] text-gray-400">
                              {item.hasPrivateAudio
                                ? "Private Storage (Session-Verified)"
                                : "Session Mock Buffer"}
                            </span>
                          </div>

                          <p className="text-xs text-gray-400 line-clamp-2">
                            &ldquo;{item.scriptText}&rdquo;
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {item.overallScore !== null && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F59E0B]/15 text-[#FBBF24] text-xs font-bold">
                              <Star className="h-3.5 w-3.5 fill-current" />
                              {item.overallScore.toFixed(2)} / 5
                            </span>
                          )}
                          <span
                            className={`text-[11px] font-bold px-2.5 py-1 rounded-lg capitalize ${
                              item.ownerDecision === "approved"
                                ? "bg-emerald-500/20 text-emerald-300"
                                : item.ownerDecision === "shortlisted"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : item.ownerDecision === "rejected"
                                    ? "bg-rose-500/20 text-rose-300"
                                    : "bg-white/[0.06] text-gray-300"
                            }`}
                          >
                            {item.ownerDecision}
                          </span>
                        </div>
                      </div>

                      {/* Audio Player Bar */}
                      <div className="flex flex-col sm:flex-row sm:items-center gap-3 bg-[#17181F] rounded-xl p-3 border border-white/8">
                        {audioSrc ? (
                          <>
                            <audio
                              ref={(el) => {
                                audioRefs.current[item.id] = el;
                              }}
                              controls
                              preload="metadata"
                              src={audioSrc}
                              onEnded={() => handlePlaybackEnded(item.id)}
                              className="w-full h-9"
                            />
                            <button
                              type="button"
                              onClick={() => handleReplay(item.id)}
                              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-gray-200 shrink-0 cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>{isId ? "Ulang" : "Replay"}</span>
                            </button>
                          </>
                        ) : item.hasPrivateAudio ? (
                          <button
                            type="button"
                            disabled={activeSession?.loading}
                            onClick={() => handleStartVerifiedPlayback(item.id)}
                            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 text-xs font-bold text-white cursor-pointer"
                          >
                            <Play className="h-3.5 w-3.5" />
                            <span>
                              {activeSession?.loading
                                ? isId
                                  ? "Membuat Sesi Playback..."
                                  : "Starting Playback Session..."
                                : isId
                                  ? "Mulai Sesi Pemutaran Terverifikasi"
                                  : "Start Verified Playback Session"}
                            </span>
                          </button>
                        ) : (
                          <p className="text-xs text-gray-400">
                            {isId
                              ? "Audio private Storage belum tersedia pada sesi ini."
                              : "Private Storage audio is unavailable in this session."}
                          </p>
                        )}
                      </div>

                      {/* Metadata & Actions Row */}
                      <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-gray-400">
                        <div className="flex flex-wrap items-center gap-3 font-mono">
                          <span>{item.inputChars} chars</span>
                          <span>{item.speed.toFixed(2)}x</span>
                          <span>Est: {formatIdr(item.estimatedCostIdr)}</span>
                          <span className="text-emerald-400">
                            Actual: {formatIdr(item.actualCostIdr)}
                          </span>
                          <span
                            className={
                              playbackVerifiedCompleted
                                ? "text-emerald-300"
                                : item.audioAccessedAt
                                  ? "text-sky-300"
                                  : "text-amber-300"
                            }
                          >
                            {playbackVerifiedCompleted
                              ? isId
                                ? "✓ Pemutaran selesai (terverifikasi server)"
                                : "✓ Playback completed (server-verified)"
                              : item.audioAccessedAt
                                ? isId
                                  ? "● Audio diakses (belum selesai diputar)"
                                  : "● Audio accessed (not yet completed)"
                                : isId
                                  ? "Belum diakses"
                                  : "Not yet accessed"}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openEvaluationEditor(item)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-white cursor-pointer"
                          >
                            <Star className="h-3.5 w-3.5 text-[#F59E0B]" />
                            <span>
                              {isEvalOpen
                                ? isId
                                  ? "Tutup Penilaian"
                                  : "Close Rating"
                                : isId
                                  ? "Nilai 7 Kriteria"
                                  : "Rate 7 Criteria"}
                            </span>
                          </button>

                          {isMascot && (
                            <button
                              type="button"
                              disabled={!canApprove || approvingId === item.id}
                              onClick={() =>
                                setApprovalConfirmId(
                                  approvalConfirmId === item.id ? null : item.id
                                )
                              }
                              title={
                                item.isMockPreview
                                  ? isId
                                    ? "Mock preview tidak dapat dikunci sebagai Voice ID resmi. Putar sampel MP3 live Kiosapi.id hingga selesai terlebih dahulu."
                                    : "Mock preview cannot be locked as a permanent Voice ID. Play a live Kiosapi.id MP3 to completion first."
                                  : !playbackVerifiedCompleted
                                    ? isId
                                      ? "Selesaikan pemutaran audio melalui sesi playback terverifikasi server terlebih dahulu (akses audio saja tidak cukup)."
                                      : "Complete playback through a server-verified playback session first (accessing audio alone is not sufficient)."
                                    : undefined
                              }
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                canApprove
                                  ? "bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                                  : "bg-white/[0.04] text-gray-500 border border-white/10 cursor-not-allowed"
                              }`}
                            >
                              <Lock className="h-3.5 w-3.5" />
                              <span>
                                {isId
                                  ? `Kunci untuk ${item.characterName}`
                                  : `Lock for ${item.characterName}`}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Explicit Owner Confirmation Gate for Locking Mascot Voice ID */}
                      {approvalConfirmId === item.id && canApprove && (
                        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
                          <p className="text-emerald-200">
                            {isId
                              ? `Konfirmasi pemilik: Kunci preset ${item.voiceId} (${item.modelId}) sebagai Voice Identity Bible resmi untuk ${item.characterName}?`
                              : `Owner confirmation: Lock ${item.voiceId} (${item.modelId}) into the official Voice Identity Bible for ${item.characterName}?`}
                          </p>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setApprovalConfirmId(null)}
                              className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-gray-300 font-semibold cursor-pointer"
                            >
                              {isId ? "Batal" : "Cancel"}
                            </button>
                            <button
                              type="button"
                              disabled={approvingId === item.id}
                              onClick={() => handleApproveAndLockMascot(item)}
                              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                            >
                              {approvingId === item.id
                                ? "..."
                                : isId
                                  ? "Ya, Kunci Permanen"
                                  : "Yes, Lock Permanently"}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Expandable 7-Criteria Evaluation Panel */}
                      {isEvalOpen && draft && (
                        <div className="rounded-xl bg-[#17181F] border border-white/10 p-4 space-y-4">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {AUDITION_EVALUATION_CRITERIA.map((criterion) => {
                              const currentVal = draft.scores[criterion.key] ?? 0;
                              return (
                                <div
                                  key={criterion.key}
                                  className="flex items-center justify-between gap-2 bg-[#090A0F] rounded-lg px-3 py-2 border border-white/8"
                                >
                                  <span className="text-xs text-gray-200">
                                    {isId ? criterion.label.id : criterion.label.en}
                                  </span>
                                  <div className="flex items-center gap-1">
                                    {[1, 2, 3, 4, 5].map((score) => (
                                      <button
                                        key={score}
                                        type="button"
                                        onClick={() =>
                                          setEvalDrafts((prev) => ({
                                            ...prev,
                                            [item.id]: {
                                              ...draft,
                                              scores: {
                                                ...draft.scores,
                                                [criterion.key]: score,
                                              },
                                            },
                                          }))
                                        }
                                        className={`h-7 w-7 rounded-md text-xs font-bold cursor-pointer transition-colors ${
                                          currentVal === score
                                            ? "bg-[#E11D48] text-white"
                                            : "bg-white/[0.05] text-gray-400 hover:text-white"
                                        }`}
                                      >
                                        {score}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div className="md:col-span-2">
                              <textarea
                                rows={2}
                                value={draft.notes}
                                onChange={(e) =>
                                  setEvalDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: { ...draft, notes: e.target.value },
                                  }))
                                }
                                placeholder={
                                  isId
                                    ? "Catatan sutradara (intonasi, emosi, kecocokan karakter)..."
                                    : "Director notes (intonation, emotion, character fit)..."
                                }
                                className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white"
                              />
                            </div>

                            <div className="space-y-2">
                              <select
                                value={draft.decision}
                                onChange={(e) =>
                                  setEvalDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: {
                                      ...draft,
                                      decision: e.target.value as
                                        | "pending"
                                        | "shortlisted"
                                        | "rejected",
                                    },
                                  }))
                                }
                                className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white"
                              >
                                <option value="pending">Pending</option>
                                <option value="shortlisted">Shortlisted</option>
                                <option value="rejected">Rejected</option>
                              </select>

                              <button
                                type="button"
                                disabled={draft.saving}
                                onClick={() => handleSaveEvaluation(item.id)}
                                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] px-3 py-2 text-xs font-bold text-white cursor-pointer"
                              >
                                <Save className="h-3.5 w-3.5" />
                                <span>
                                  {draft.saving
                                    ? "..."
                                    : isId
                                      ? "Simpan Penilaian"
                                      : "Save Evaluation"}
                                </span>
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =====================================================================
          TAB 2: VOICE IDENTITY BIBLE (NEOZ, VARA, YUJI — NEVER AUTO-LOCKED)
      ===================================================================== */}
      {activeTab === "bible" && (() => {
        const livePresetConflicts = detectVoicePresetConflicts({
          mascotBible,
          npcAssignments,
        });

        return (
        <div className="space-y-5">
          {/* Governance & Conflict Status Banner */}
          <div className="rounded-2xl bg-[#17181F] border border-[#F59E0B]/35 p-5 flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 text-xs sm:text-sm text-gray-300">
            <div className="flex items-start gap-3">
              <ShieldCheck className="h-5 w-5 text-[#F59E0B] shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <p className="font-bold text-white">
                  {isId
                    ? "Aturan Perlindungan Identitas Suara SHAA Productions (Kiosapi.id · Grok TTS · xai/grok-tts)"
                    : "SHAA Productions Voice Identity Protection Rules (Kiosapi.id · Grok TTS · xai/grok-tts)"}
                </p>
                <p className="text-xs text-gray-400 leading-relaxed">
                  {isId
                    ? "Voice ID untuk Neoz (KEEP), Vara (SOFTEN), dan Yuji (CHAOS) TIDAK PERNAH dikunci otomatis berdasarkan nama preset saja. Wajib audisi nyata Kiosapi.id Grok TTS (xai/grok-tts, Rp 500/1.000 karakter), pemutaran terverifikasi server, bebas konflik antar-maskot maupun NPC retroaktif, serta full-row immutable versioning. Keterbatasan jujur Grok TTS: tersedia 5 preset bawaan (leo, ara, rex, eve, sal) tanpa custom voice cloning; API menerima language ('id'/'en') & speed (0.75–1.35x); volume ditangani FFmpeg; tanpa field emotion/pitch khusus."
                    : "Voice IDs for Neoz (KEEP), Vara (SOFTEN), and Yuji (CHAOS) are NEVER auto-locked by preset name. Requires real non-mock Kiosapi.id Grok TTS (xai/grok-tts, Rp 500/1,000 chars) auditions, server-verified playback, zero mascot/retroactive NPC conflicts, and immutable versioning. Honest Grok TTS limitation: 5 built-in presets (leo, ara, rex, eve, sal) with no custom voice cloning; API supports language ('id'/'en') & speed (0.75–1.35x); FFmpeg handles volume; no dedicated emotion/pitch JSON fields."}
                </p>
                <p className="text-[11px] font-mono text-[#FBBF24]">
                  {isId
                    ? `Estimasi Audisi Grok TTS 3 Maskot (Neoz leo + Vara ara + Yuji rex · ${grokThreeMascotEstimate.inputChars} kar): ${formatIdr(grokThreeMascotEstimate.netIdr)} (tarif referensi Rp 500 / 1.000 karakter)`
                    : `3-Mascot Grok TTS Audition Est. (Neoz leo + Vara ara + Yuji rex · ${grokThreeMascotEstimate.inputChars} chars): ${formatIdr(grokThreeMascotEstimate.netIdr)} (reference rate Rp 500 / 1,000 chars)`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold border ${
                  livePresetConflicts.length === 0
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : "bg-rose-500/15 text-rose-300 border-rose-500/40"
                }`}
              >
                {livePresetConflicts.length === 0 ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {isId ? "Konflik Preset: 0 (Aman)" : "Preset Conflicts: 0 (Clean)"}
                  </>
                ) : (
                  <>
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {isId
                      ? `${livePresetConflicts.length} Konflik Preset Terdeteksi`
                      : `${livePresetConflicts.length} Preset Conflict(s) Detected`}
                  </>
                )}
              </span>

              <Link
                href="/production"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-[11px] font-semibold text-gray-200 transition-colors"
              >
                <Mic className="h-3.5 w-3.5 text-[#E11D48]" />
                <span>{isId ? "Buka Production TTS" : "Open Production TTS"}</span>
              </Link>
            </div>
          </div>

          {/* Explicit Blocking Conflict Alert (Mascot↔Mascot or Retroactive Mascot↔NPC) */}
          {livePresetConflicts.length > 0 && (
            <div className="rounded-2xl bg-rose-500/12 border border-rose-500/40 p-4 space-y-1.5 text-xs text-rose-200">
              <p className="font-bold flex items-center gap-1.5 text-rose-100">
                <AlertTriangle className="h-4 w-4 text-rose-300" />
                {isId
                  ? "Konflik Preset Suara Terdeteksi — Harus Diselesaikan Sebelum Kunci / Produksi"
                  : "Voice Preset Conflicts Detected — Resolve Before Locking / Production"}
              </p>
              <ul className="list-disc pl-5 space-y-1">
                {livePresetConflicts.map((c, idx) => (
                  <li key={`${c.kind}-${c.voiceId}-${idx}`}>{c.message}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {mascotBible.map((entry) => {
              const mascotMeta = OFFICIAL_MASCOTS.find(
                (m) => m.slug === entry.characterSlug
              );
              const plan = MASCOT_VOICE_CANDIDATE_PLANS[entry.characterSlug];
              const shortlist = MASCOT_AUDITION_SHORTLISTS[entry.characterSlug];
              const liveBilingual = computeMascotBilingualAuditionStatus({
                characterSlug: entry.characterSlug,
                approvedVoiceId: entry.approvedVoiceId,
                isLocked: entry.isLocked,
                auditions,
              });
              const mascotConflicts = livePresetConflicts.filter((c) =>
                c.participants.some(
                  (p) => p.toLowerCase() === entry.characterName.toLowerCase()
                )
              );
              const candidateNpcCollisions = shortlist.filter((vid) =>
                npcAssignments.some((n) => n.isActive && n.voiceId === vid)
              );
              const baselineSpeed =
                entry.approvedSpeed ??
                entry.baselineSpeed ??
                plan.baselineSpeed;
              const versionHistory = entry.versionHistory ?? [];
              const ttsReady =
                entry.isLocked &&
                Boolean(entry.approvedVoiceId) &&
                mascotConflicts.length === 0;

              const langBadge = (
                state: typeof liveBilingual.idStatus,
                code: "id-ID" | "en-US"
              ) => {
                if (state === "approved_real_audition") {
                  return {
                    label: `${code}: ${isId ? "Teruji & Disetujui" : "Audited & Approved"}`,
                    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
                  };
                }
                if (state === "real_audition_completed_pending_lock") {
                  return {
                    label: `${code}: ${isId ? "Audisi Nyata · Menunggu Kunci" : "Real Audition · Pending Lock"}`,
                    cls: "bg-sky-500/15 text-sky-300 border-sky-500/35",
                  };
                }
                if (state === "audition_required") {
                  return {
                    label: `${code}: ${isId ? "Perlu Audisi Nyata" : "Real Audition Required"}`,
                    cls: "bg-amber-500/15 text-amber-300 border-amber-500/35",
                  };
                }
                return {
                  label: `${code}: ${isId ? "Belum Diaudisi" : "Not Audited"}`,
                  cls: "bg-white/[0.05] text-gray-300 border-white/15",
                };
              };

              const idBadge = langBadge(liveBilingual.idStatus, "id-ID");
              const enBadge = langBadge(liveBilingual.enStatus, "en-US");

              return (
                <article
                  key={entry.characterSlug}
                  className="studio-card rounded-2xl p-5 space-y-4 flex flex-col justify-between border border-white/10"
                >
                  <div className="space-y-3.5">
                    {/* Header: Mascot Identity + Lock Status */}
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[#F59E0B] font-semibold">
                          {isId ? "Maskot Resmi" : "Official Mascot"} · {plan.personalityCanon} · v{entry.voiceVersion}
                        </p>
                        <h3 className="text-xl font-extrabold text-white mt-0.5">
                          {entry.characterName}
                        </h3>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                          entry.isLocked
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                            : "bg-amber-500/15 text-amber-300 border-amber-500/40"
                        }`}
                      >
                        {entry.isLocked ? (
                          <>
                            <Lock className="h-3 w-3" />
                            {isId ? "Terkunci" : "Locked"}
                          </>
                        ) : (
                          <>
                            <Unlock className="h-3 w-3" />
                            {isId ? "Draft / Belum Dikunci" : "Draft / Unlocked"}
                          </>
                        )}
                      </span>
                    </div>

                    {/* Personality chips */}
                    <div className="flex flex-wrap gap-1.5">
                      {(isId
                        ? entry.personalityProfile.traitsId
                        : entry.personalityProfile.traitsEn
                      ).map((trait) => (
                        <span
                          key={trait}
                          className="text-[11px] px-2 py-0.5 rounded-md bg-white/[0.05] text-gray-300 border border-white/8"
                        >
                          {trait}
                        </span>
                      ))}
                    </div>

                    {/* Core Voice Spec + Baseline Speed + Conflict & TTS Readiness */}
                    <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3.5 space-y-2 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-400">Provider / Model</span>
                        <span className="font-mono text-gray-200 text-right">
                          Kiosapi.id ·{" "}
                          {entry.modelId === "xai/grok-tts"
                            ? "Grok TTS (xai/grok-tts)"
                            : `${entry.modelId} (legacy)`}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-400">Approved Voice ID</span>
                        <span
                          className={`font-mono font-bold text-right ${
                            entry.approvedVoiceId ? "text-emerald-300" : "text-amber-300"
                          }`}
                        >
                          {entry.approvedVoiceId ??
                            (isId ? "Menunggu Audisi Nyata" : "Pending Real Audition")}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-400">
                          {isId ? "Baseline Speed" : "Baseline Speed"}
                        </span>
                        <span className="font-mono text-white text-right">
                          {baselineSpeed.toFixed(2)}x{" "}
                          <span className="text-[10px] text-gray-400">
                            {entry.approvedSpeed
                              ? isId
                                ? "(disetujui owner · clamp 0.75–1.35x)"
                                : "(owner-approved · 0.75–1.35x clamp)"
                              : isId
                                ? "(default maskot · clamp 0.75–1.35x)"
                                : "(mascot default · 0.75–1.35x clamp)"}
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-400">
                          {isId ? "Status Audisi" : "Audition Evidence"}
                        </span>
                        <span className="font-mono text-right">
                          <span className="text-emerald-300">
                            {liveBilingual.idRealCompletedAuditionCount +
                              liveBilingual.enRealCompletedAuditionCount}{" "}
                            {isId ? "nyata" : "real"}
                          </span>
                          {" · "}
                          <span className="text-amber-300/90">
                            {liveBilingual.mockPreviewAuditionCount} mock (Rp 0)
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-gray-400">
                          {isId ? "Konflik Preset" : "Preset Conflicts"}
                        </span>
                        <span
                          className={`font-semibold text-right ${
                            mascotConflicts.length > 0
                              ? "text-rose-300"
                              : candidateNpcCollisions.length > 0
                                ? "text-amber-300"
                                : "text-emerald-300"
                          }`}
                        >
                          {mascotConflicts.length > 0
                            ? isId
                              ? `${mascotConflicts.length} Bentrok Aktif`
                              : `${mascotConflicts.length} Active Conflict`
                            : candidateNpcCollisions.length > 0
                              ? isId
                                ? `Kandidat dipakai NPC (${candidateNpcCollisions.join(", ")})`
                                : `Candidate used by NPC (${candidateNpcCollisions.join(", ")})`
                              : isId
                                ? "Bebas Konflik"
                                : "No Conflicts"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2 pt-1 border-t border-white/8">
                        <span className="text-gray-400">
                          {isId ? "Kesiapan Production TTS" : "Production TTS Readiness"}
                        </span>
                        <span
                          className={`font-bold text-right ${
                            ttsReady
                              ? initialSnapshot.paidVoiceGenerationEnabled
                                ? "text-emerald-300"
                                : "text-[#FBBF24]"
                              : "text-rose-300"
                          }`}
                        >
                          {ttsReady
                            ? initialSnapshot.paidVoiceGenerationEnabled
                              ? isId
                                ? "Siap Sintesis TTS"
                                : "Ready for TTS"
                              : isId
                                ? "Voice Terkunci · Paid Gate OFF"
                                : "Voice Locked · Paid Gate OFF"
                            : isId
                              ? "Belum Siap (Perlu Approval)"
                              : "Not Ready (Approval Needed)"}
                        </span>
                      </div>
                    </div>

                    {/* Bilingual Language Audit Status (Strictly Real Non-Mock Auditions) */}
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                        {isId
                          ? "Bahasa Teruji (Voice ID Sama · Non-Mock)"
                          : "Audited Languages (Same Voice ID · Non-Mock)"}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${idBadge.cls}`}
                        >
                          {idBadge.label}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${enBadge.cls}`}
                        >
                          {enBadge.label}
                        </span>
                      </div>
                      <p className="text-[10px] text-gray-400 leading-relaxed">
                        {liveBilingual.disclosure}
                      </p>
                    </div>

                    {/* Voice Guidance */}
                    <div className="space-y-1 text-xs">
                      <p className="text-gray-300 leading-relaxed">
                        <span className="font-semibold text-emerald-400">
                          {isId ? "Target Suara:" : "Target Voice:"}
                        </span>{" "}
                        {entry.personalityProfile.desiredVoice}
                      </p>
                      <p className="text-gray-400 leading-relaxed">
                        <span className="font-semibold text-rose-400">
                          {isId ? "Hindari:" : "Avoid:"}
                        </span>{" "}
                        {entry.personalityProfile.avoid}
                      </p>
                    </div>

                    {/* Immutable Version History */}
                    <div className="rounded-xl bg-[#090A0F]/80 border border-white/8 p-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                          {isId ? "Riwayat Versi Immutable" : "Immutable Version History"}
                        </p>
                        <span className="text-[10px] font-mono text-gray-500">
                          {versionHistory.length} {isId ? "versi" : "versions"}
                        </span>
                      </div>
                      {versionHistory.length === 0 ? (
                        <p className="text-[11px] text-gray-500">
                          {isId
                            ? "Belum ada versi terkunci (v1 draft). Persetujuan owner pertama akan membuat snapshot permanen."
                            : "No locked versions yet (v1 draft). First owner approval creates an immutable snapshot."}
                        </p>
                      ) : (
                        <ul className="space-y-1 max-h-28 overflow-y-auto pr-1">
                          {versionHistory.map((h) => (
                            <li
                              key={`${entry.characterSlug}-v${h.version}-${h.language}`}
                              className="flex items-center justify-between gap-2 text-[10px] font-mono bg-[#17181F] rounded-md px-2 py-1 border border-white/8"
                            >
                              <span className="text-gray-200 truncate">
                                v{h.version} · {h.voiceId ?? "draft"} · {h.language.toUpperCase()}
                                {h.approvedSpeed ? ` · ${h.approvedSpeed.toFixed(2)}x` : ""}
                              </span>
                              <span
                                className={
                                  h.isLocked ? "text-emerald-300 shrink-0" : "text-amber-300 shrink-0"
                                }
                              >
                                {h.isLocked ? "LOCKED" : h.approvedStatus.toUpperCase()}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  {/* Aligned Audition Candidate Shortlist (Primary vs Backup) */}
                  <div className="pt-3 border-t border-white/8 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
                        {isId ? "Kandidat Audisi Resmi" : "Official Audition Candidates"}
                      </p>
                      <span className="text-[10px] text-gray-500">
                        {isId ? "Klik untuk audisi" : "Click to audition"}
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-400 leading-snug">
                      {isId ? plan.rationale.id : plan.rationale.en}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {shortlist.map((presetId) => {
                        const isPrimaryCandidate =
                          plan.primaryAuditionCandidates.includes(presetId);
                        const usedByNpc = npcAssignments.find(
                          (n) => n.isActive && n.voiceId === presetId
                        );
                        return (
                          <button
                            key={presetId}
                            type="button"
                            onClick={() => {
                              handleSelectCharacter(entry.characterSlug);
                              setSelectedVoiceId(presetId);
                              setSpeed(baselineSpeed);
                              setActiveTab("audition");
                            }}
                            style={{
                              borderColor: mascotMeta?.accentHex
                                ? `${mascotMeta.accentHex}55`
                                : undefined,
                            }}
                            className={`font-mono text-[10px] px-2 py-1 rounded-lg bg-[#090A0F] hover:bg-white/[0.08] border cursor-pointer inline-flex items-center gap-1 ${
                              usedByNpc
                                ? "border-amber-500/50 text-amber-200"
                                : "border-white/15 text-gray-200"
                            }`}
                          >
                            <span>{presetId}</span>
                            <span
                              className={`px-1 rounded text-[9px] font-sans font-bold ${
                                isPrimaryCandidate
                                  ? "bg-[#E11D48]/25 text-rose-200"
                                  : "bg-white/[0.06] text-gray-400"
                              }`}
                            >
                              {isPrimaryCandidate
                                ? isId
                                  ? "Utama"
                                  : "Primary"
                                : isId
                                  ? "Cadangan"
                                  : "Backup"}
                            </span>
                            {usedByNpc && (
                              <span className="text-[9px] text-amber-300">· NPC</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
        );
      })()}

      {/* =====================================================================
          TAB 3: NPC VOICE ASSIGNMENT & CROSS-EPISODE CONSISTENCY
      ===================================================================== */}
      {activeTab === "npcs" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Assign NPC Form */}
          <form
            onSubmit={handleCreateNpcAssignment}
            className="lg:col-span-5 studio-card rounded-2xl p-5 sm:p-6 space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-white">
                {isId ? "Tetapkan Suara NPC Lintas Episode" : "Assign Cross-Episode NPC Voice"}
              </h3>
              <p className="text-xs text-gray-400 mt-1">
                {isId
                  ? "Preset yang sudah dikunci untuk Neoz, Vara, atau Yuji otomatis dikecualikan agar suara NPC tidak bentrok dengan karakter utama."
                  : "Presets locked to Neoz, Vara, or Yuji are automatically excluded so NPCs never share a main character voice."}
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-gray-300 font-semibold mb-1">
                  {isId ? "Nama NPC" : "NPC Name"}
                </label>
                <input
                  type="text"
                  required
                  value={npcName}
                  onChange={(e) => setNpcName(e.target.value)}
                  placeholder={isId ? "Contoh: Sensei Ryu, Ibu Kafe" : "e.g., Sensei Ryu, Cafe Owner"}
                  className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3.5 py-2.5 text-sm text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-300 font-semibold mb-1">
                    {isId ? "Peran" : "Role"}
                  </label>
                  <select
                    value={npcRole}
                    onChange={(e) => setNpcRole(e.target.value)}
                    className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2.5 text-xs text-white"
                  >
                    <option value="supporting">Supporting</option>
                    <option value="mentor">Mentor</option>
                    <option value="antagonist">Antagonist</option>
                    <option value="narrator">Narrator</option>
                    <option value="episodic">Episodic Guest</option>
                  </select>
                </div>

                <div>
                  <label className="block text-gray-300 font-semibold mb-1">
                    {isId ? "Model TTS" : "TTS Model"}
                  </label>
                  <select
                    value={npcModelId}
                    onChange={(e) =>
                      setNpcModelId(e.target.value as KiosApiIdTtsModelId)
                    }
                    className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2.5 text-xs text-white"
                  >
                    <option value="xai/grok-tts">
                      Grok TTS · xai/grok-tts (Rp 500/1k)
                    </option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-gray-300 font-semibold mb-1">
                  {isId
                    ? `Preset Suara Grok Tersedia (${availableNpcPresets.length}/${VERIFIED_INDONESIAN_VOICE_PRESETS.length})`
                    : `Available Grok Voice Preset (${availableNpcPresets.length}/${VERIFIED_INDONESIAN_VOICE_PRESETS.length})`}
                </label>
                <select
                  value={npcVoiceId}
                  onChange={(e) =>
                    setNpcVoiceId(e.target.value as KiosApiIdIndonesianVoiceId | "")
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2.5 text-xs font-mono text-white"
                >
                  <option value="">
                    {isId
                      ? "-- Pilih preset NPC secara eksplisit --"
                      : "-- Explicitly select NPC preset --"}
                  </option>
                  {availableNpcPresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} ({p.gender})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-gray-300 font-semibold mb-1">
                    {isId ? "Mulai Episode" : "First Episode"}
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={npcFirstEp}
                    onChange={(e) => setNpcFirstEp(Number(e.target.value) || 1)}
                    className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-300 font-semibold mb-1">
                    {isId ? "Episode Akhir (Opsional)" : "Last Episode (Optional)"}
                  </label>
                  <input
                    type="number"
                    min={npcFirstEp}
                    value={npcLastEp}
                    onChange={(e) => setNpcLastEp(e.target.value)}
                    placeholder={isId ? "Seterusnya" : "Ongoing"}
                    className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-gray-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={npcRecurring}
                  onChange={(e) => setNpcRecurring(e.target.checked)}
                  className="accent-[#E11D48] h-4 w-4"
                />
                <span>
                  {isId
                    ? "NPC Recurring (pertahankan suara yang sama lintas episode)"
                    : "Recurring NPC (preserve identical voice across episodes)"}
                </span>
              </label>

              <div>
                <label className="block text-gray-300 font-semibold mb-1">
                  {isId ? "Catatan Emosi & Gaya Bicara" : "Emotion & Delivery Notes"}
                </label>
                <textarea
                  rows={2}
                  value={npcEmotionNotes}
                  onChange={(e) => setNpcEmotionNotes(e.target.value)}
                  placeholder={
                    isId
                      ? "Bijaksana, tempo agak pelan, nada hangat..."
                      : "Wise, measured pacing, warm resonance..."
                  }
                  className="w-full rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white"
                />
              </div>

              <button
                type="submit"
                disabled={savingNpc}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] disabled:opacity-50 px-4 py-3 text-xs font-bold text-white cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>
                  {savingNpc
                    ? "..."
                    : isId
                      ? "Simpan Penetapan Suara NPC"
                      : "Save NPC Voice Assignment"}
                </span>
              </button>
            </div>
          </form>

          {/* Right Column: Active NPC List + Episode Consistency Checker */}
          <div className="lg:col-span-7 space-y-5">
            <section className="studio-card rounded-2xl p-5 sm:p-6 space-y-4">
              <h3 className="text-base font-bold text-white">
                {isId
                  ? `Daftar Suara NPC Aktif (${npcAssignments.length})`
                  : `Active NPC Voice Assignments (${npcAssignments.length})`}
              </h3>

              {npcAssignments.length === 0 ? (
                <p className="text-xs text-gray-400 bg-[#090A0F] border border-dashed border-white/10 rounded-xl p-6 text-center">
                  {isId
                    ? "Belum ada NPC yang ditetapkan. Tambahkan NPC pendukung atau recurring melalui formulir di samping."
                    : "No NPCs assigned yet. Add a supporting or recurring NPC using the form."}
                </p>
              ) : (
                <div className="space-y-2.5">
                  {npcAssignments.map((npc) => (
                    <div
                      key={npc.id}
                      className="studio-list-item rounded-xl bg-[#090A0F] border border-white/10 p-3.5 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-white">
                            {npc.npcName}
                          </span>
                          <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-white/[0.06] text-gray-300">
                            {npc.npcRole}
                          </span>
                          <span className="font-mono text-xs text-[#FBBF24]">
                            {npc.voiceId}
                          </span>
                        </div>
                        <p className="text-[11px] text-gray-400">
                          {npc.modelId} · Ep {npc.firstEpisodeNumber}
                          {npc.lastEpisodeNumber
                            ? `–${npc.lastEpisodeNumber}`
                            : isId
                              ? " – Seterusnya"
                              : " – Ongoing"}
                          {npc.emotionNotes ? ` · ${npc.emotionNotes}` : ""}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteNpc(npc.id)}
                        aria-label={`Remove ${npc.npcName}`}
                        className="p-2 rounded-lg bg-white/[0.04] hover:bg-rose-500/20 text-gray-400 hover:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Cross-Episode Voice Resolver Simulator */}
            <section className="studio-card rounded-2xl p-5 sm:p-6 space-y-3">
              <div className="flex items-center gap-2">
                <Search className="h-4 w-4 text-[#F59E0B]" />
                <h3 className="text-sm font-bold text-white">
                  {isId
                    ? "Uji Konsistensi Suara Antar-Episode"
                    : "Cross-Episode Voice Consistency Tester"}
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <input
                  type="text"
                  value={lookupSpeaker}
                  onChange={(e) => setLookupSpeaker(e.target.value)}
                  placeholder="Neoz / Vara / Yuji / NPC"
                  className="sm:col-span-2 rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2 text-white"
                />
                <input
                  type="number"
                  min={1}
                  value={lookupEpisode}
                  onChange={(e) => setLookupEpisode(Number(e.target.value) || 1)}
                  className="rounded-xl bg-[#090A0F] border border-white/15 px-3 py-2 text-white"
                />
              </div>
              <div className="rounded-xl bg-[#090A0F] border border-white/10 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="text-gray-300">
                  Source:{" "}
                  <strong className="text-[#FBBF24]">{resolvedLookup.source}</strong>
                </span>
                <span className="font-mono text-white">
                  Voice ID:{" "}
                  <strong
                    className={
                      resolvedLookup.voiceId ? "text-emerald-300" : "text-gray-400"
                    }
                  >
                    {resolvedLookup.voiceId ?? "unassigned"}
                  </strong>
                </span>
                <span className="font-mono text-gray-400">
                  {resolvedLookup.modelId}
                </span>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
