"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Headphones,
  Lock,
  Mic,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  Users,
} from "lucide-react";
import type { UiLanguage } from "@/lib/i18n/types";
import type { MascotSlug } from "@/lib/mascots/official-mascots";
import {
  calculateKiosApiIdTtsCostIdr,
  type KiosApiIdTtsModelId,
} from "@/lib/providers/cost-calculator";
import {
  isLegacyMiniMaxVoiceId,
  type KiosApiIdIndonesianVoiceId,
} from "@/lib/providers/voice-presets";
import { GROK_CANONICAL_PERSONA_VOICE_MAP } from "@/lib/voice/manual-selection";
import {
  evaluateCharacterApprovalWorkflow,
  formatVoiceAuditionErrorMessage,
  isAuditionEligibleForSelection,
  isAuditionPlaybackVerified,
  isLiveKiosApiIdAudition,
  MASCOT_APPROVAL_IDENTITIES,
  VOICE_APPROVAL_MESSAGES,
  type SelectedVoiceCandidate,
  type VoiceApprovalWorkflowStage,
  type VoiceAuditionErrorPayload,
} from "@/lib/voice/approval-workflow";
import {
  clampExpressiveSpeed,
  getCharacterBaselineSpeed,
} from "@/lib/voice/expressive-cues";
import {
  getAuditionScriptForCharacter,
  getAvailableNpcVoicePresets,
  MASCOT_AUDITION_SHORTLISTS,
  VERIFIED_GROK_VOICE_PRESETS,
  VERIFIED_INDONESIAN_VOICE_PRESETS,
} from "@/lib/voice/presets";
import type {
  AuditionSampleWithUrl,
  VoiceStudioSnapshot,
} from "@/lib/voice/voice-repository";
import type {
  NpcVoiceAssignmentRecord,
  VoiceIdentityBibleEntry,
} from "@/lib/voice/voice-service";

export interface PlaybackSessionView {
  playbackSessionId: string;
  playbackToken: string;
  blobUrl: string;
  loading?: boolean;
  completing?: boolean;
}

interface VoiceApprovalWorkflowBoardProps {
  lang: UiLanguage;
  projectId?: string | null;
  paidVoiceGenerationEnabled: boolean;
  mascotBible: VoiceIdentityBibleEntry[];
  auditions: AuditionSampleWithUrl[];
  npcAssignments: NpcVoiceAssignmentRecord[];
  playbackSessions: Record<string, PlaybackSessionView>;
  onStartVerifiedPlayback: (auditionId: string) => Promise<void>;
  onPlaybackEnded: (auditionId: string) => Promise<void>;
  onRefreshFromDb: () => Promise<VoiceStudioSnapshot | null>;
  onDeleteNpc: (id: string) => Promise<void>;
}

function formatIdr(amount: number): string {
  return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
}

const WORKFLOW_STEPS: readonly {
  id: VoiceApprovalWorkflowStage;
  labelId: string;
  labelEn: string;
}[] = [
  { id: "draft", labelId: "DRAFT", labelEn: "DRAFT" },
  { id: "audition", labelId: "AUDITION", labelEn: "AUDITION" },
  { id: "selected", labelId: "SELECTED", labelEn: "SELECTED" },
  { id: "approved_locked", labelId: "APPROVED & LOCKED", labelEn: "APPROVED & LOCKED" },
];

function stepOrder(stage: VoiceApprovalWorkflowStage): number {
  switch (stage) {
    case "draft":
      return 0;
    case "audition":
      return 1;
    case "selected":
      return 2;
    case "approved_locked":
      return 3;
  }
}

export function VoiceApprovalWorkflowBoard({
  lang,
  projectId,
  paidVoiceGenerationEnabled,
  mascotBible,
  auditions,
  npcAssignments,
  playbackSessions,
  onStartVerifiedPlayback,
  onPlaybackEnded,
  onRefreshFromDb,
  onDeleteNpc,
}: VoiceApprovalWorkflowBoardProps) {
  const isId = lang === "id";

  // Explicit candidate chosen for AUDITION generation (initially EMPTY — NEVER auto-selected!)
  const [auditionCandidateByMascot, setAuditionCandidateByMascot] = useState<
    Record<MascotSlug, KiosApiIdIndonesianVoiceId | "">
  >({
    neoz: "",
    vara: "",
    yuji: "",
  });

  // Model chosen per mascot for live Kiosapi.id MP3 audition (Active primary: Grok TTS)
  const [modelByMascot, setModelByMascot] = useState<
    Record<MascotSlug, KiosApiIdTtsModelId>
  >({
    neoz: "xai/grok-tts",
    vara: "xai/grok-tts",
    yuji: "xai/grok-tts",
  });

  const [showAllPresetsByMascot, setShowAllPresetsByMascot] = useState<
    Record<MascotSlug, boolean>
  >({
    neoz: false,
    vara: false,
    yuji: false,
  });

  // Explicit SELECTED candidate (only populated after owner clicks "Pilih Suara Ini" on a listened live audition)
  const [selectedByMascot, setSelectedByMascot] = useState<
    Record<MascotSlug, SelectedVoiceCandidate | null>
  >({
    neoz: null,
    vara: null,
    yuji: null,
  });

  // Busy & feedback state per mascot
  const [busyMascot, setBusyMascot] = useState<
    Record<MascotSlug, "audition" | "approve" | "unlock" | null>
  >({
    neoz: null,
    vara: null,
    yuji: null,
  });
  const [feedbackByMascot, setFeedbackByMascot] = useState<
    Record<MascotSlug, { tone: "success" | "warning" | "error"; text: string } | null>
  >({
    neoz: null,
    vara: null,
    yuji: null,
  });

  // Explicit unlock modal/inline form per locked mascot
  const [unlockOpenMascot, setUnlockOpenMascot] = useState<MascotSlug | null>(null);
  const [unlockReason, setUnlockReason] = useState("");

  // NPC explicit workflow state (ZERO auto-selected preset!)
  const [npcName, setNpcName] = useState("");
  const [npcRole, setNpcRole] = useState("supporting");
  const [npcCandidateVoiceId, setNpcCandidateVoiceId] = useState<
    KiosApiIdIndonesianVoiceId | ""
  >("");
  const [npcModelId, setNpcModelId] = useState<KiosApiIdTtsModelId>(
    "xai/grok-tts"
  );
  const [npcSelectedCandidate, setNpcSelectedCandidate] =
    useState<SelectedVoiceCandidate | null>(null);
  const [npcBusy, setNpcBusy] = useState<"audition" | "approve" | null>(null);
  const [npcFeedback, setNpcFeedback] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);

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

  const unapprovedMascotNames = useMemo(
    () =>
      mascotBible
        .filter((m) => !(m.isLocked && m.approvedStatus === "approved" && m.approvedVoiceId))
        .map((m) => m.characterName),
    [mascotBible]
  );

  const handleManualSyncFromDb = async () => {
    setRefreshingAll(true);
    try {
      await onRefreshFromDb();
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleGenerateMascotLiveAudition = async (slug: MascotSlug, name: string) => {
    const candidateVoiceId = auditionCandidateByMascot[slug];
    if (!candidateVoiceId) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "warning",
          text: isId
            ? `Pilih salah satu kandidat preset Kiosapi.id untuk ${name} terlebih dahulu.`
            : `Select a Kiosapi.id preset candidate for ${name} first.`,
        },
      }));
      return;
    }

    if (!paidVoiceGenerationEnabled) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "error",
          text: isId
            ? "Paid Voice Generation belum aktif (SHAA_ENABLE_PAID_VOICE_GENERATION != true)."
            : "Paid Voice Generation is disabled.",
        },
      }));
      return;
    }

    const modelId = modelByMascot[slug];
    const baselineSpeed = getCharacterBaselineSpeed(slug);
    const scriptText = getAuditionScriptForCharacter(slug, "character_script", "id");

    setBusyMascot((prev) => ({ ...prev, [slug]: "audition" }));
    setFeedbackByMascot((prev) => ({ ...prev, [slug]: null }));

    try {
      const res = await fetch("/api/voice/auditions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          characterSlug: slug,
          characterName: name,
          voiceId: candidateVoiceId,
          modelId,
          sampleType: "character_script",
          scriptText,
          language: "id",
          speed: baselineSpeed,
          executionMode: "live_paid",
        }),
      });

      const data = (await res.json()) as VoiceAuditionErrorPayload & {
        audition?: AuditionSampleWithUrl;
      };

      if (!res.ok || !data.audition) {
        throw new Error(formatVoiceAuditionErrorMessage(data, res.status, lang));
      }

      // Sync fresh snapshot from Supabase, then immediately open verified audio player
      await onRefreshFromDb();
      if (data.audition.hasPrivateAudio) {
        await onStartVerifiedPlayback(data.audition.id);
      }

      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "success",
          text: `${VOICE_APPROVAL_MESSAGES.auditionCreated[lang]} ${VOICE_APPROVAL_MESSAGES.listenFirst[lang]} (${candidateVoiceId} · ${formatIdr(data.audition!.actualCostIdr)})`,
        },
      }));
    } catch (err) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "error",
          text:
            err instanceof Error
              ? err.message
              : isId
                ? "Gagal membuat audisi Live MP3 Kiosapi.id."
                : "Failed to generate live Kiosapi.id MP3 audition.",
        },
      }));
    } finally {
      setBusyMascot((prev) => ({ ...prev, [slug]: null }));
    }
  };

  const handleSelectMascotAudition = (
    slug: MascotSlug,
    audition: AuditionSampleWithUrl
  ) => {
    if (!isAuditionEligibleForSelection(audition)) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "warning",
          text: !isLiveKiosApiIdAudition(audition)
            ? isId
              ? "Mock preview tidak dapat dipilih untuk dikunci. Buat audisi Live MP3 Kiosapi.id terlebih dahulu."
              : "Mock previews cannot be locked. Generate a live Kiosapi.id MP3 audition first."
            : VOICE_APPROVAL_MESSAGES.listenFirst[lang],
        },
      }));
      return;
    }

    setSelectedByMascot((prev) => ({
      ...prev,
      [slug]: {
        auditionId: audition.id,
        voiceId: audition.voiceId,
        modelId: audition.modelId,
        speed: clampExpressiveSpeed(
          typeof audition.speed === "number" && Number.isFinite(audition.speed)
            ? audition.speed
            : getCharacterBaselineSpeed(slug)
        ),
      },
    }));

    setFeedbackByMascot((prev) => ({
      ...prev,
      [slug]: {
        tone: "success",
        text: `${VOICE_APPROVAL_MESSAGES.candidateSelected[lang]} (${audition.voiceId} · ${audition.modelId})`,
      },
    }));
  };

  const handleApproveAndLockMascot = async (
    slug: MascotSlug,
    entry: VoiceIdentityBibleEntry
  ) => {
    const selected = selectedByMascot[slug];
    if (!selected) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "warning",
          text: isId
            ? "Klik 'Pilih Suara Ini' pada audisi yang sudah didengarkan terlebih dahulu."
            : "Click 'Select This Voice' on a listened audition first.",
        },
      }));
      return;
    }

    setBusyMascot((prev) => ({ ...prev, [slug]: "approve" }));
    setFeedbackByMascot((prev) => ({ ...prev, [slug]: null }));

    try {
      const res = await fetch("/api/voice/bible/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          targetMascot: slug,
          auditionId: selected.auditionId,
          candidateVoiceId: selected.voiceId,
          candidateModelId: selected.modelId,
          ownerExplicitlyApproved: true,
          approvedSpeed: selected.speed,
          ...(projectId ? { projectId } : {}),
          ...(entry.voiceProfileId ? { voiceProfileId: entry.voiceProfileId } : {}),
          requireUnlocked: true,
        }),
      });

      const data = (await res.json()) as {
        entry?: VoiceIdentityBibleEntry;
        verifiedFromDb?: boolean;
        voiceProfileId?: string;
        error?: string;
      };

      if (!res.ok || !data.entry || !data.verifiedFromDb) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      // Mandatory DB re-fetch: never rely solely on HTTP 200 or local click state
      const freshSnapshot = await onRefreshFromDb();
      const verifiedEntry = freshSnapshot?.mascotBible.find(
        (m) => m.characterSlug === slug
      );
      if (
        !verifiedEntry ||
        !verifiedEntry.isLocked ||
        verifiedEntry.approvedStatus !== "approved" ||
        verifiedEntry.approvedVoiceId !== selected.voiceId
      ) {
        throw new Error(
          isId
            ? "Verifikasi ulang dari Supabase belum menunjukkan status Approved & Locked."
            : "Re-reading from Supabase did not confirm Approved & Locked state."
        );
      }

      setSelectedByMascot((prev) => ({ ...prev, [slug]: null }));
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "success",
          text: `${VOICE_APPROVAL_MESSAGES.approvedAndLocked[lang]} (${verifiedEntry.approvedVoiceId} · v${verifiedEntry.voiceVersion})`,
        },
      }));
    } catch (err) {
      const detail = err instanceof Error ? err.message : "";
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "error",
          text: detail
            ? `${VOICE_APPROVAL_MESSAGES.approvalFailed[lang]} (${detail})`
            : VOICE_APPROVAL_MESSAGES.approvalFailed[lang],
        },
      }));
    } finally {
      setBusyMascot((prev) => ({ ...prev, [slug]: null }));
    }
  };

  const handleExplicitUnlockMascot = async (slug: MascotSlug) => {
    const cleanReason = unlockReason.trim();
    if (cleanReason.length < 3) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "warning",
          text: isId
            ? "Masukkan alasan perubahan suara (minimal 3 karakter) untuk membuka kunci."
            : "Enter a reason (at least 3 characters) to authorize unlocking.",
        },
      }));
      return;
    }

    setBusyMascot((prev) => ({ ...prev, [slug]: "unlock" }));
    setFeedbackByMascot((prev) => ({ ...prev, [slug]: null }));

    try {
      const res = await fetch("/api/voice/bible/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          targetMascot: slug,
          reason: cleanReason,
          ...(projectId ? { projectId } : {}),
          ownerExplicitlyRequestedUnlock: true,
        }),
      });
      const data = (await res.json()) as {
        unlockedVersion?: number;
        verifiedFromDb?: boolean;
        error?: string;
      };
      if (!res.ok || !data.verifiedFromDb) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      await onRefreshFromDb();
      setUnlockOpenMascot(null);
      setUnlockReason("");
      setSelectedByMascot((prev) => ({ ...prev, [slug]: null }));
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "success",
          text: isId
            ? `Versi baru v${data.unlockedVersion ?? ""} dibuka untuk perubahan suara. Versi lama tetap tersimpan secara permanen.`
            : `New version v${data.unlockedVersion ?? ""} unlocked for replacement. Prior locked version remains preserved.`,
        },
      }));
    } catch (err) {
      setFeedbackByMascot((prev) => ({
        ...prev,
        [slug]: {
          tone: "error",
          text:
            err instanceof Error
              ? err.message
              : isId
                ? "Gagal membuka kunci Voice ID."
                : "Failed to unlock Voice ID.",
        },
      }));
    } finally {
      setBusyMascot((prev) => ({ ...prev, [slug]: null }));
    }
  };

  // NPC handlers (strictly explicit — zero auto-selection!)
  const normalizedNpcSlug = useMemo(
    () =>
      npcName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "") || "",
    [npcName]
  );

  const npcLiveAuditions = useMemo(
    () =>
      auditions.filter(
        (a) =>
          a.characterSlug !== "neoz" &&
          a.characterSlug !== "vara" &&
          a.characterSlug !== "yuji" &&
          isLiveKiosApiIdAudition(a) &&
          (!normalizedNpcSlug || a.characterSlug === normalizedNpcSlug)
      ),
    [auditions, normalizedNpcSlug]
  );

  const handleGenerateNpcLiveAudition = async () => {
    if (npcName.trim().length < 2) {
      setNpcFeedback({
        tone: "warning",
        text: isId ? "Masukkan nama NPC (minimal 2 karakter)." : "Enter an NPC name (min 2 chars).",
      });
      return;
    }
    if (!npcCandidateVoiceId) {
      setNpcFeedback({
        tone: "warning",
        text: isId
          ? "Pilih kandidat preset Kiosapi.id untuk NPC secara eksplisit (tidak ada preset otomatis)."
          : "Explicitly select a Kiosapi.id preset for this NPC (no auto-selection).",
      });
      return;
    }
    if (!paidVoiceGenerationEnabled) {
      setNpcFeedback({
        tone: "error",
        text: isId ? "Paid Voice Generation belum aktif." : "Paid Voice Generation is disabled.",
      });
      return;
    }

    setNpcBusy("audition");
    setNpcFeedback(null);
    try {
      const scriptText = getAuditionScriptForCharacter("shared", "shared_script", "id");
      const res = await fetch("/api/voice/auditions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          characterSlug: normalizedNpcSlug || "npc_audition",
          characterName: npcName.trim(),
          voiceId: npcCandidateVoiceId,
          modelId: npcModelId,
          sampleType: "shared_script",
          scriptText,
          language: "id",
          speed: 1.0,
          executionMode: "live_paid",
        }),
      });
      const data = (await res.json()) as VoiceAuditionErrorPayload & {
        audition?: AuditionSampleWithUrl;
      };
      if (!res.ok || !data.audition) {
        throw new Error(formatVoiceAuditionErrorMessage(data, res.status, lang));
      }
      await onRefreshFromDb();
      if (data.audition.hasPrivateAudio) {
        await onStartVerifiedPlayback(data.audition.id);
      }
      setNpcFeedback({
        tone: "success",
        text: `${VOICE_APPROVAL_MESSAGES.auditionCreated[lang]} ${VOICE_APPROVAL_MESSAGES.listenFirst[lang]}`,
      });
    } catch (err) {
      setNpcFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to generate NPC audition.",
      });
    } finally {
      setNpcBusy(null);
    }
  };

  const handleSelectNpcAudition = (audition: AuditionSampleWithUrl) => {
    if (!isAuditionEligibleForSelection(audition)) {
      setNpcFeedback({
        tone: "warning",
        text: VOICE_APPROVAL_MESSAGES.listenFirst[lang],
      });
      return;
    }
    setNpcSelectedCandidate({
      auditionId: audition.id,
      voiceId: audition.voiceId,
      modelId: audition.modelId,
      speed: audition.speed,
    });
    setNpcFeedback({
      tone: "success",
      text: `${VOICE_APPROVAL_MESSAGES.candidateSelected[lang]} (${audition.voiceId})`,
    });
  };

  const handleApproveAndLockNpc = async () => {
    if (!npcSelectedCandidate || npcName.trim().length < 2) {
      setNpcFeedback({
        tone: "warning",
        text: isId
          ? "Lengkapi nama NPC, dengarkan audisi, lalu klik 'Pilih Suara Ini' terlebih dahulu."
          : "Enter NPC name, listen to the audition, and click 'Select This Voice' first.",
      });
      return;
    }

    setNpcBusy("approve");
    setNpcFeedback(null);
    try {
      const res = await fetch("/api/voice/npcs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          npcName: npcName.trim(),
          npcRole,
          isRecurring: true,
          modelId: npcSelectedCandidate.modelId,
          voiceId: npcSelectedCandidate.voiceId,
          emotionNotes: "",
          firstEpisodeNumber: 1,
          lastEpisodeNumber: null,
        }),
      });
      const data = (await res.json()) as {
        assignment?: NpcVoiceAssignmentRecord;
        persistedToDb?: boolean;
        error?: string;
      };
      if (!res.ok || !data.assignment || !data.persistedToDb) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      const fresh = await onRefreshFromDb();
      const confirmed = fresh?.npcAssignments.find(
        (n) => n.id === data.assignment!.id
      );
      if (!confirmed) {
        throw new Error(
          isId
            ? "Verifikasi ulang dari Supabase tidak menemukan penetapan NPC tersebut."
            : "Re-reading from Supabase did not confirm the NPC assignment."
        );
      }

      setNpcSelectedCandidate(null);
      setNpcCandidateVoiceId("");
      setNpcName("");
      setNpcFeedback({
        tone: "success",
        text: `${VOICE_APPROVAL_MESSAGES.approvedAndLocked[lang]} (NPC: ${confirmed.npcName} · ${confirmed.voiceId})`,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "";
      setNpcFeedback({
        tone: "error",
        text: detail
          ? `${VOICE_APPROVAL_MESSAGES.approvalFailed[lang]} (${detail})`
          : VOICE_APPROVAL_MESSAGES.approvalFailed[lang],
      });
    } finally {
      setNpcBusy(null);
    }
  };

  return (
    <section
      aria-label="Voice Identity Approval and Lock Workflow"
      className="studio-card rounded-2xl p-5 sm:p-6 space-y-5 border border-[#F59E0B]/40"
    >
      {/* Header & Global Approval Progress */}
      <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/40">
              <ShieldCheck className="h-3.5 w-3.5" />
              DRAFT → AUDITION → SELECTED → APPROVED &amp; LOCKED
            </span>
            {unapprovedMascotNames.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-200 border border-rose-500/40">
                <ShieldAlert className="h-3.5 w-3.5" />
                {isId
                  ? `Menunggu Persetujuan Owner: ${unapprovedMascotNames.join(", ")}`
                  : `Pending Owner Approval: ${unapprovedMascotNames.join(", ")}`}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {isId
                  ? "Semua Maskot Resmi Approved & Locked"
                  : "All Official Mascots Approved & Locked"}
              </span>
            )}
          </div>

          <h3 className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
            {isId
              ? "Persetujuan & Kunci Voice ID (Neoz · Vara · Yuji · NPC)"
              : "Voice ID Approval & Permanent Lock (Neoz · Vara · Yuji · NPC)"}
          </h3>
          <p className="text-xs text-gray-400 max-w-3xl leading-relaxed">
            {isId
              ? "Pilih kandidat preset Kiosapi.id secara eksplisit untuk tiap karakter, buat audisi Live MP3, dengarkan sampai selesai, klik 'Pilih Suara Ini', lalu klik 'Setujui & Kunci Voice ID'. Status hanya menjadi Approved & Locked setelah tersimpan dan terverifikasi ulang dari Supabase."
              : "Explicitly select a Kiosapi.id preset candidate per character, generate a Live MP3 audition, listen to completion, click 'Select This Voice', then click 'Approve & Lock Voice ID'. Status becomes Approved & Locked strictly after verified persistence in Supabase."}
          </p>
        </div>

        <button
          type="button"
          disabled={refreshingAll}
          onClick={() => void handleManualSyncFromDb()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 px-3.5 py-2 text-xs font-semibold text-gray-200 shrink-0 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
          <span>{isId ? "Sinkronkan Status Supabase" : "Sync from Supabase"}</span>
        </button>
      </div>

      {/* 3 Dedicated Official Mascot Sections: Neoz, Vara, Yuji */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {MASCOT_APPROVAL_IDENTITIES.map((meta) => {
          const entry = mascotBible.find((m) => m.characterSlug === meta.slug);
          if (!entry) return null;

          const charAuditions = auditions.filter((a) => a.characterSlug === meta.slug);
          const liveAuditions = charAuditions.filter(isLiveKiosApiIdAudition);
          const selectedCandidate = selectedByMascot[meta.slug];
          const workflow = evaluateCharacterApprovalWorkflow({
            entry,
            characterAuditions: charAuditions,
            selectedCandidate,
          });
          const shortlist = MASCOT_AUDITION_SHORTLISTS[meta.slug];
          const showAll = showAllPresetsByMascot[meta.slug];
          const presetOptions = showAll
            ? VERIFIED_GROK_VOICE_PRESETS
            : VERIFIED_GROK_VOICE_PRESETS.filter((p) => shortlist.includes(p.id));
          const chosenCandidate = auditionCandidateByMascot[meta.slug];
          const chosenModel = modelByMascot[meta.slug];
          const scriptSample = getAuditionScriptForCharacter(meta.slug, "character_script", "id");
          const estCost = calculateKiosApiIdTtsCostIdr({
            inputChars: scriptSample.length,
            modelId: chosenModel,
          });
          const busy = busyMascot[meta.slug];
          const feedback = feedbackByMascot[meta.slug];
          const currentStepIdx = stepOrder(workflow.stage);

          return (
            <article
              key={meta.slug}
              data-testid={`voice-approval-card-${meta.slug}`}
              className={`rounded-2xl bg-[#090A0F] border p-5 flex flex-col justify-between space-y-4 ${
                workflow.isApprovedAndLocked
                  ? "border-emerald-500/45"
                  : workflow.stage === "selected"
                    ? "border-[#F59E0B]/60"
                    : "border-white/12"
              }`}
            >
              <div className="space-y-4">
                {/* Character Header & Lock Status */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-lg font-extrabold text-white">{meta.name}</h4>
                    <p className="text-[11px] text-gray-400 mt-0.5 leading-snug">
                      {isId ? meta.identitySummaryId : meta.identitySummaryEn}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border shrink-0 ${
                      workflow.isApprovedAndLocked
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                        : workflow.stage === "selected"
                          ? "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40"
                          : workflow.stage === "audition"
                            ? "bg-sky-500/15 text-sky-300 border-sky-500/40"
                            : "bg-white/[0.06] text-gray-300 border-white/15"
                    }`}
                  >
                    {workflow.isApprovedAndLocked ? (
                      <>
                        <Lock className="h-3 w-3" />
                        Approved &amp; Locked
                      </>
                    ) : workflow.stage === "selected" ? (
                      <>
                        <Check className="h-3 w-3" />
                        Selected
                      </>
                    ) : workflow.stage === "audition" ? (
                      <>
                        <Headphones className="h-3 w-3" />
                        Audition
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3 w-3" />
                        Draft
                      </>
                    )}
                  </span>
                </div>

                {/* 4-Step Progress Strip */}
                <div className="grid grid-cols-4 gap-1 text-[9px] font-bold">
                  {WORKFLOW_STEPS.map((st, idx) => {
                    const reached = idx <= currentStepIdx;
                    return (
                      <div
                        key={st.id}
                        className={`rounded-md px-1.5 py-1 text-center truncate border ${
                          reached
                            ? workflow.isApprovedAndLocked
                              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                              : "bg-[#F59E0B]/15 border-[#F59E0B]/40 text-[#FBBF24]"
                            : "bg-white/[0.03] border-white/8 text-gray-500"
                        }`}
                      >
                        {isId ? st.labelId : st.labelEn}
                      </div>
                    );
                  })}
                </div>

                {/* Per-Character Feedback Toast */}
                {feedback && (
                  <div
                    role="status"
                    className={`rounded-xl px-3 py-2 text-[11px] flex items-start gap-2 border ${
                      feedback.tone === "success"
                        ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                        : feedback.tone === "warning"
                          ? "bg-amber-500/15 border-amber-500/35 text-amber-200"
                          : "bg-rose-500/15 border-rose-500/35 text-rose-200"
                    }`}
                  >
                    {feedback.tone === "success" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    )}
                    <span>{feedback.text}</span>
                  </div>
                )}

                {/* LOCKED STATE VIEW (Hides misleading approval button; shows active Voice ID + explicit Unlock flow) */}
                {workflow.isApprovedAndLocked ? (
                  <div className="space-y-3">
                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/35 p-3.5 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-emerald-200 font-semibold">Voice ID Aktif</span>
                        <span className="font-mono font-extrabold text-emerald-300">
                          {entry.approvedVoiceId}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-gray-400">Provider / Model</span>
                        <span className="font-mono text-gray-200">
                          Kiosapi.id ·{" "}
                          {entry.modelId === "xai/grok-tts"
                            ? "Grok TTS (xai/grok-tts)"
                            : `${entry.modelId} (legacy)`}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-gray-400">Status &amp; Versi</span>
                        <span className="font-mono text-emerald-300">
                          Approved &amp; Locked · v{entry.voiceVersion}
                        </span>
                      </div>
                      {entry.approvedAt && (
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-gray-400">Disetujui Pada</span>
                          <span className="font-mono text-gray-300">
                            {new Date(entry.approvedAt).toLocaleString(
                              isId ? "id-ID" : "en-US"
                            )}
                          </span>
                        </div>
                      )}
                      {entry.approvedVoiceId && isLegacyMiniMaxVoiceId(entry.approvedVoiceId) && (
                        <div className="mt-2 pt-2 border-t border-emerald-500/25 text-[11px] text-sky-200 leading-snug">
                          <span className="font-bold text-sky-300">
                            {isId
                              ? `Grok TTS (xai/grok-tts) Siap Tanpa Unlock → ${GROK_CANONICAL_PERSONA_VOICE_MAP[meta.slug]}`
                              : `Grok TTS (xai/grok-tts) Ready Without Unlock → ${GROK_CANONICAL_PERSONA_VOICE_MAP[meta.slug]}`}
                          </span>
                          <p className="text-[10px] text-gray-300 mt-0.5">
                            {isId
                              ? `Saat produksi memakai Grok TTS, ${meta.name} otomatis menggunakan preset Grok '${GROK_CANONICAL_PERSONA_VOICE_MAP[meta.slug]}' tanpa mengirim Voice ID MiniMax. Kunci Voice Bible MiniMax ini tetap aman.`
                              : `When producing with Grok TTS, ${meta.name} automatically uses Grok preset '${GROK_CANONICAL_PERSONA_VOICE_MAP[meta.slug]}' without sending MiniMax Voice IDs. This locked MiniMax Bible remains untouched.`}
                          </p>
                        </div>
                      )}
                    </div>

                    {unlockOpenMascot === meta.slug ? (
                      <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3 space-y-2.5 text-xs">
                        <p className="font-bold text-amber-200">
                          {isId
                            ? `Buka Kunci & Buat Versi Baru untuk ${meta.name}?`
                            : `Unlock & Create New Version for ${meta.name}?`}
                        </p>
                        <p className="text-[11px] text-amber-200/80">
                          {isId
                            ? `Versi v${entry.voiceVersion} (${entry.approvedVoiceId}) tetap tersimpan utuh di database. Versi baru v${entry.voiceVersion + 1} akan dibuat untuk memilih suara pengganti.`
                            : `Version v${entry.voiceVersion} (${entry.approvedVoiceId}) stays immutable in Supabase. A new version v${entry.voiceVersion + 1} will be created to audition a replacement.`}
                        </p>
                        <input
                          type="text"
                          value={unlockReason}
                          onChange={(e) => setUnlockReason(e.target.value)}
                          placeholder={
                            isId
                              ? "Alasan ganti suara (mis. ingin nada lebih rendah)..."
                              : "Reason for voice change..."
                          }
                          className="w-full rounded-lg bg-[#090A0F] border border-white/15 px-3 py-2 text-xs text-white"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setUnlockOpenMascot(null);
                              setUnlockReason("");
                            }}
                            className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-gray-300 text-xs font-semibold cursor-pointer"
                          >
                            {isId ? "Batal" : "Cancel"}
                          </button>
                          <button
                            type="button"
                            disabled={busy === "unlock"}
                            onClick={() => void handleExplicitUnlockMascot(meta.slug)}
                            className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {busy === "unlock"
                              ? "..."
                              : isId
                                ? "Konfirmasi Buka Kunci"
                                : "Confirm Unlock"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setUnlockOpenMascot(meta.slug);
                          setUnlockReason("");
                        }}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/15 px-3 py-2 text-xs font-semibold text-gray-200 cursor-pointer"
                      >
                        <Unlock className="h-3.5 w-3.5 text-[#F59E0B]" />
                        <span>
                          {isId ? "Buka Kunci / Ganti Suara" : "Unlock / Change Voice"}
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  /* UNLOCKED WORKFLOW: 1. Candidate -> 2. Live MP3 & Listen -> 3. Pilih Suara Ini -> 4. Setujui & Kunci Voice ID */
                  <div className="space-y-3.5">
                    {entry.unlockedForChange && entry.previousApprovedVoiceId && (
                      <p className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                        {isId
                          ? `Mode Ganti Suara (v${entry.voiceVersion}) aktif. Suara terkunci sebelumnya: ${entry.previousApprovedVoiceId}.`
                          : `Replacement Mode (v${entry.voiceVersion}) active. Previously locked: ${entry.previousApprovedVoiceId}.`}
                      </p>
                    )}

                    {/* Step 1: Candidate Selector */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-gray-300">
                          {isId ? "1. Kandidat Preset Kiosapi.id" : "1. Kiosapi.id Preset Candidates"}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setShowAllPresetsByMascot((prev) => ({
                              ...prev,
                              [meta.slug]: !prev[meta.slug],
                            }))
                          }
                          className="text-[10px] font-semibold text-[#FBBF24] hover:underline cursor-pointer"
                        >
                          {showAll
                            ? isId
                              ? `Shortlist (${shortlist.length})`
                              : `Shortlist (${shortlist.length})`
                            : isId
                              ? `Semua ${VERIFIED_INDONESIAN_VOICE_PRESETS.length} Preset Grok`
                              : `All ${VERIFIED_INDONESIAN_VOICE_PRESETS.length} Grok Presets`}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {presetOptions.map((preset) => {
                          const isChosen = chosenCandidate === preset.id;
                          const lockedElsewhere = mascotBible.find(
                            (m) =>
                              m.characterSlug !== meta.slug &&
                              m.isLocked &&
                              m.approvedVoiceId === preset.id
                          );
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={Boolean(lockedElsewhere)}
                              onClick={() =>
                                setAuditionCandidateByMascot((prev) => ({
                                  ...prev,
                                  [meta.slug]: preset.id,
                                }))
                              }
                              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono border text-left transition-all ${
                                lockedElsewhere
                                  ? "bg-white/[0.02] border-white/5 text-gray-600 cursor-not-allowed"
                                  : isChosen
                                    ? "bg-[#E11D48]/20 border-[#E11D48] text-white font-bold cursor-pointer"
                                    : "bg-[#14161D] border-white/12 text-gray-300 hover:border-white/30 cursor-pointer"
                              }`}
                            >
                              {preset.id}
                              {lockedElsewhere ? ` (${lockedElsewhere.characterName})` : ""}
                            </button>
                          );
                        })}
                      </div>

                      {/* Model + Generate Live MP3 */}
                      <div className="flex items-center gap-2 pt-1">
                        <select
                          aria-label={`Model TTS ${meta.name}`}
                          value={chosenModel}
                          onChange={(e) =>
                            setModelByMascot((prev) => ({
                              ...prev,
                              [meta.slug]: e.target.value as KiosApiIdTtsModelId,
                            }))
                          }
                          className="rounded-lg bg-[#14161D] border border-white/12 px-2.5 py-2 text-[11px] text-white font-mono"
                        >
                          <option value="xai/grok-tts">Grok TTS (Rp 500/1k)</option>
                        </select>

                        <button
                          type="button"
                          disabled={
                            !paidVoiceGenerationEnabled ||
                            !chosenCandidate ||
                            busy !== null
                          }
                          onClick={() =>
                            void handleGenerateMascotLiveAudition(meta.slug, meta.name)
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed px-3 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>
                            {busy === "audition"
                              ? isId
                                ? "Membuat MP3..."
                                : "Generating..."
                              : isId
                                ? `Generate Live MP3 (${formatIdr(estCost.netIdr)})`
                                : `Generate Live MP3 (${formatIdr(estCost.netIdr)})`}
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* Step 2: Live Auditions Player & "Pilih Suara Ini" */}
                    <div className="space-y-2 pt-2 border-t border-white/8">
                      <span className="text-[11px] font-bold text-gray-300 block">
                        {isId
                          ? `2. Audisi Live MP3 & Pemutar (${liveAuditions.length})`
                          : `2. Live MP3 Auditions & Player (${liveAuditions.length})`}
                      </span>

                      {liveAuditions.length === 0 ? (
                        <div className="rounded-xl bg-[#14161D] border border-dashed border-white/12 p-3 text-[11px] text-gray-400 space-y-1">
                          <p>
                            {isId
                              ? `Belum ada audisi Live MP3 Kiosapi.id untuk ${meta.name}. Pilih kandidat di atas lalu klik Generate Live MP3.`
                              : `No live Kiosapi.id MP3 auditions for ${meta.name} yet. Pick a candidate above and click Generate Live MP3.`}
                          </p>
                          {workflow.hasMockOnlyAuditions && (
                            <p className="text-amber-300/90">
                              {isId
                                ? "Catatan: Sampel sebelumnya adalah Mock Preview (Rp 0) dan tidak boleh dikunci sebagai Voice ID resmi."
                                : "Note: Prior samples are Mock Previews (Rp 0) and cannot be locked as permanent Voice IDs."}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
                          {liveAuditions.slice(0, 4).map((aud) => {
                            const session = playbackSessions[aud.id];
                            const listened = isAuditionPlaybackVerified(aud);
                            const isSelectedThis =
                              selectedCandidate?.auditionId === aud.id;
                            return (
                              <div
                                key={aud.id}
                                className={`rounded-xl p-2.5 space-y-2 border ${
                                  isSelectedThis
                                    ? "bg-[#F59E0B]/10 border-[#F59E0B]/55"
                                    : "bg-[#14161D] border-white/10"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="font-mono font-bold text-white truncate">
                                    {aud.voiceId}
                                  </span>
                                  <span className="font-mono text-[10px] text-gray-400 shrink-0">
                                    {aud.modelId === "xai/grok-tts"
                                      ? "Grok TTS"
                                      : aud.modelId.includes("hd")
                                        ? "Legacy HD"
                                        : "Legacy Turbo"}{" "}
                                    · {formatIdr(aud.actualCostIdr)}
                                  </span>
                                </div>

                                {session?.blobUrl ? (
                                  <audio
                                    controls
                                    preload="metadata"
                                    src={session.blobUrl}
                                    onEnded={() => void onPlaybackEnded(aud.id)}
                                    className="w-full h-8"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    disabled={session?.loading}
                                    onClick={() => void onStartVerifiedPlayback(aud.id)}
                                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#E11D48]/20 hover:bg-[#E11D48]/35 border border-[#E11D48]/45 px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                                  >
                                    <Play className="h-3 w-3" />
                                    <span>
                                      {session?.loading
                                        ? "..."
                                        : isId
                                          ? "Putar Audisi MP3"
                                          : "Play MP3 Audition"}
                                    </span>
                                  </button>
                                )}

                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className={`text-[10px] font-semibold ${
                                      listened ? "text-emerald-300" : "text-amber-300"
                                    }`}
                                  >
                                    {listened
                                      ? isId
                                        ? "✓ Selesai didengarkan"
                                        : "✓ Playback verified"
                                      : VOICE_APPROVAL_MESSAGES.listenFirst[lang]}
                                  </span>

                                  <button
                                    type="button"
                                    disabled={!listened}
                                    onClick={() => handleSelectMascotAudition(meta.slug, aud)}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                                      isSelectedThis
                                        ? "bg-[#F59E0B] text-black cursor-pointer"
                                        : listened
                                          ? "bg-white/[0.1] hover:bg-[#F59E0B] hover:text-black text-white cursor-pointer"
                                          : "bg-white/[0.03] text-gray-500 border border-white/10 cursor-not-allowed"
                                    }`}
                                  >
                                    {isSelectedThis
                                      ? isId
                                        ? "✓ Dipilih"
                                        : "✓ Selected"
                                      : isId
                                        ? "Pilih Suara Ini"
                                        : "Select This Voice"}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Step 3 & 4: Selected Summary + "Setujui & Kunci Voice ID" Button */}
                    {selectedCandidate && workflow.showApprovalButton && (
                      <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3 space-y-2.5">
                        <div className="text-[11px] space-y-0.5">
                          <p className="font-bold text-emerald-200">
                            {isId ? "Kandidat Terpilih:" : "Selected Candidate:"}
                          </p>
                          <p className="font-mono text-white font-bold">
                            {selectedCandidate.voiceId}{" "}
                            <span className="text-gray-400 font-normal">
                              ({selectedCandidate.modelId})
                            </span>
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={!workflow.canApproveAndLock || busy !== null}
                          onClick={() => void handleApproveAndLockMascot(meta.slug, entry)}
                          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-3.5 py-2.5 text-xs font-extrabold text-white shadow-md shadow-emerald-600/20 cursor-pointer"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>
                            {busy === "approve"
                              ? isId
                                ? "Menyimpan & Mengunci..."
                                : "Saving & Locking..."
                              : isId
                                ? "Setujui & Kunci Voice ID"
                                : "Approve & Lock Voice ID"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {/* 4th Dedicated Section: NPC Voice Identity Bible (Explicit Only — ZERO Auto-Selection) */}
      <div
        data-testid="voice-approval-card-npc"
        className="rounded-2xl bg-[#090A0F] border border-white/12 p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-base font-extrabold text-white flex items-center gap-2">
              <Users className="h-4 w-4 text-[#F59E0B]" />
              <span>{isId ? "NPC · Voice Identity Bible (Eksplisit Owner)" : "NPC · Voice Identity Bible (Owner-Explicit)"}</span>
            </h4>
            <p className="text-[11px] text-gray-400 mt-0.5">
              {isId
                ? "NPC wajib menggunakan Voice Identity Bible yang disetujui owner. Tidak ada preset otomatis — pilih preset yang tidak bentrok dengan Neoz/Vara/Yuji, buat Live MP3, dengarkan, klik 'Pilih Suara Ini', lalu 'Setujui & Kunci Voice ID'."
                : "NPCs must use owner-approved Voice Identity Bible entries. Zero auto-selection — choose a non-conflicting preset, generate Live MP3, listen, click 'Select This Voice', then 'Approve & Lock Voice ID'."}
            </p>
          </div>
          <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-white/[0.06] text-gray-300 border border-white/10">
            {npcAssignments.length} {isId ? "NPC Terkunci" : "Locked NPC(s)"}
          </span>
        </div>

        {npcFeedback && (
          <div
            role="status"
            className={`rounded-xl px-3.5 py-2.5 text-xs flex items-start gap-2 border ${
              npcFeedback.tone === "success"
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                : npcFeedback.tone === "warning"
                  ? "bg-amber-500/15 border-amber-500/35 text-amber-200"
                  : "bg-rose-500/15 border-rose-500/35 text-rose-200"
            }`}
          >
            {npcFeedback.tone === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span>{npcFeedback.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
          <div className="lg:col-span-7 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={npcName}
                onChange={(e) => {
                  setNpcName(e.target.value);
                  setNpcSelectedCandidate(null);
                }}
                placeholder={isId ? "Nama NPC (mis. Zeus, Sensei)..." : "NPC Name..."}
                className="rounded-xl bg-[#14161D] border border-white/12 px-3 py-2 text-white placeholder:text-gray-500"
              />
              <select
                value={npcRole}
                onChange={(e) => setNpcRole(e.target.value)}
                className="rounded-xl bg-[#14161D] border border-white/12 px-3 py-2 text-white"
              >
                <option value="supporting">Supporting</option>
                <option value="mentor">Mentor</option>
                <option value="antagonist">Antagonist</option>
                <option value="narrator">Narrator</option>
                <option value="episodic">Episodic Guest</option>
              </select>
              <select
                value={npcModelId}
                onChange={(e) => setNpcModelId(e.target.value as KiosApiIdTtsModelId)}
                className="rounded-xl bg-[#14161D] border border-white/12 px-3 py-2 text-white font-mono"
              >
                <option value="xai/grok-tts">Grok TTS · xai/grok-tts (Rp 500/1k)</option>
              </select>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <select
                aria-label="Kandidat Preset NPC"
                value={npcCandidateVoiceId}
                onChange={(e) =>
                  setNpcCandidateVoiceId(
                    e.target.value as KiosApiIdIndonesianVoiceId | ""
                  )
                }
                className="flex-1 rounded-xl bg-[#14161D] border border-white/12 px-3 py-2 text-white font-mono"
              >
                <option value="">
                  {isId
                    ? `-- Pilih kandidat preset Grok NPC (${availableNpcPresets.length}/${VERIFIED_INDONESIAN_VOICE_PRESETS.length} tersedia) --`
                    : `-- Select Grok NPC preset candidate (${availableNpcPresets.length}/${VERIFIED_INDONESIAN_VOICE_PRESETS.length} available) --`}
                </option>
                {availableNpcPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} ({p.gender})
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={
                  !paidVoiceGenerationEnabled ||
                  !npcCandidateVoiceId ||
                  npcName.trim().length < 2 ||
                  npcBusy !== null
                }
                onClick={() => void handleGenerateNpcLiveAudition()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed px-4 py-2 font-bold text-white cursor-pointer shrink-0"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>
                  {npcBusy === "audition"
                    ? "..."
                    : isId
                      ? "Generate Live MP3 NPC"
                      : "Generate NPC Live MP3"}
                </span>
              </button>
            </div>

            {/* NPC Live Auditions + Select & Lock */}
            {npcLiveAuditions.length > 0 && (
              <div className="space-y-2">
                {npcLiveAuditions.slice(0, 3).map((aud) => {
                  const session = playbackSessions[aud.id];
                  const listened = isAuditionPlaybackVerified(aud);
                  const isSel = npcSelectedCandidate?.auditionId === aud.id;
                  return (
                    <div
                      key={aud.id}
                      className={`rounded-xl p-2.5 space-y-2 border ${
                        isSel
                          ? "bg-[#F59E0B]/10 border-[#F59E0B]/55"
                          : "bg-[#14161D] border-white/10"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-white">
                          {aud.characterName}{" "}
                          <span className="font-mono text-[#FBBF24]">{aud.voiceId}</span>
                        </span>
                        <span className="text-[10px] font-mono text-gray-400">
                          {formatIdr(aud.actualCostIdr)}
                        </span>
                      </div>

                      {session?.blobUrl ? (
                        <audio
                          controls
                          preload="metadata"
                          src={session.blobUrl}
                          onEnded={() => void onPlaybackEnded(aud.id)}
                          className="w-full h-8"
                        />
                      ) : (
                        <button
                          type="button"
                          disabled={session?.loading}
                          onClick={() => void onStartVerifiedPlayback(aud.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#E11D48]/20 hover:bg-[#E11D48]/35 border border-[#E11D48]/45 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                        >
                          <Play className="h-3 w-3" />
                          <span>{isId ? "Putar Audisi NPC" : "Play NPC Audition"}</span>
                        </button>
                      )}

                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-[10px] font-semibold ${
                            listened ? "text-emerald-300" : "text-amber-300"
                          }`}
                        >
                          {listened
                            ? isId
                              ? "✓ Selesai didengarkan"
                              : "✓ Playback verified"
                            : VOICE_APPROVAL_MESSAGES.listenFirst[lang]}
                        </span>
                        <button
                          type="button"
                          disabled={!listened}
                          onClick={() => handleSelectNpcAudition(aud)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                            isSel
                              ? "bg-[#F59E0B] text-black cursor-pointer"
                              : listened
                                ? "bg-white/[0.1] hover:bg-[#F59E0B] hover:text-black text-white cursor-pointer"
                                : "bg-white/[0.03] text-gray-500 cursor-not-allowed"
                          }`}
                        >
                          {isSel
                            ? isId
                              ? "✓ Dipilih"
                              : "✓ Selected"
                            : isId
                              ? "Pilih Suara Ini"
                              : "Select This Voice"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {npcSelectedCandidate && (
              <button
                type="button"
                disabled={npcBusy !== null}
                onClick={() => void handleApproveAndLockNpc()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 px-4 py-2.5 text-xs font-extrabold text-white cursor-pointer"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>
                  {npcBusy === "approve"
                    ? "..."
                    : isId
                      ? `Setujui & Kunci Voice ID NPC (${npcSelectedCandidate.voiceId})`
                      : `Approve & Lock NPC Voice ID (${npcSelectedCandidate.voiceId})`}
                </span>
              </button>
            )}
          </div>

          {/* Saved & Locked NPCs from Supabase */}
          <div className="lg:col-span-5 rounded-xl bg-[#14161D] border border-white/10 p-3.5 space-y-2.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
              {isId ? "NPC Disetujui & Terkunci di Supabase" : "Approved & Locked NPCs in Supabase"}
            </p>
            {npcAssignments.length === 0 ? (
              <p className="text-[11px] text-gray-500">
                {isId
                  ? "Belum ada NPC yang disetujui owner. Tidak ada preset otomatis untuk NPC."
                  : "No owner-approved NPCs yet. No automatic NPC presets."}
              </p>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
                {npcAssignments.map((npc) => (
                  <div
                    key={npc.id}
                    className="rounded-lg bg-[#090A0F] border border-emerald-500/25 px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-white truncate">
                        {npc.npcName}{" "}
                        <span className="text-[10px] font-normal text-gray-400">
                          ({npc.npcRole})
                        </span>
                      </p>
                      <p className="font-mono text-[10px] text-emerald-300 truncate">
                        {npc.voiceId} · Approved &amp; Locked
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onDeleteNpc(npc.id)}
                      aria-label={`Remove ${npc.npcName}`}
                      className="p-1.5 rounded-lg bg-white/[0.04] hover:bg-rose-500/20 text-gray-400 hover:text-rose-300 cursor-pointer shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
