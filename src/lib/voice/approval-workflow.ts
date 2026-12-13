import type { MascotSlug } from "@/lib/mascots/official-mascots";
import type { KiosApiIdTtsModelId } from "@/lib/providers/cost-calculator";
import type { KiosApiIdIndonesianVoiceId } from "@/lib/providers/voice-presets";
import type { AuditionSampleWithUrl } from "./voice-repository";
import type { VoiceIdentityBibleEntry } from "./voice-service";

export type VoiceApprovalWorkflowStage =
  | "draft"
  | "audition"
  | "selected"
  | "approved_locked";

export interface SelectedVoiceCandidate {
  auditionId: string;
  voiceId: KiosApiIdIndonesianVoiceId;
  modelId: KiosApiIdTtsModelId;
  speed: number;
}

export interface CharacterIdentityMeta {
  slug: MascotSlug;
  name: string;
  identitySummaryId: string;
  identitySummaryEn: string;
}

export const MASCOT_APPROVAL_IDENTITIES: readonly CharacterIdentityMeta[] = [
  {
    slug: "neoz",
    name: "Neoz",
    identitySummaryId: "Laki-laki, dingin, misterius, suara rendah dan sedikit serak.",
    identitySummaryEn: "Male, cold, mysterious, low and slightly raspy voice.",
  },
  {
    slug: "vara",
    name: "Vara",
    identitySummaryId: "Perempuan, hangat, lembut, dewasa, dan ekspresif.",
    identitySummaryEn: "Female, warm, gentle, mature, and expressive.",
  },
  {
    slug: "yuji",
    name: "Yuji",
    identitySummaryId: "Laki-laki, energik, ceria, playful, dan jahil.",
    identitySummaryEn: "Male, energetic, cheerful, playful, and mischievous.",
  },
] as const;

export const VOICE_APPROVAL_MESSAGES = {
  auditionCreated: {
    id: "Audisi berhasil dibuat.",
    en: "Audition successfully generated.",
  },
  listenFirst: {
    id: "Silakan dengarkan audisi terlebih dahulu.",
    en: "Please listen to the audition completely first.",
  },
  candidateSelected: {
    id: "Kandidat suara berhasil dipilih.",
    en: "Voice candidate selected.",
  },
  approvedAndLocked: {
    id: "Voice ID berhasil disetujui dan dikunci.",
    en: "Voice ID approved and permanently locked.",
  },
  approvalFailed: {
    id: "Gagal menyimpan persetujuan. Silakan coba lagi.",
    en: "Failed to save approval. Please try again.",
  },
} as const;

export function isAuditionPlaybackVerified(
  audition: Pick<
    AuditionSampleWithUrl,
    "audioAccessedAt" | "playbackCompletedAt" | "listenedAt"
  >
): boolean {
  return Boolean(
    audition.audioAccessedAt && audition.playbackCompletedAt && audition.listenedAt
  );
}

export function isLiveKiosApiIdAudition(
  audition: Pick<AuditionSampleWithUrl, "isMockPreview" | "provider">
): boolean {
  return !audition.isMockPreview && audition.provider === "kiosapi_id";
}

export function isAuditionEligibleForSelection(
  audition: Pick<
    AuditionSampleWithUrl,
    "isMockPreview" | "provider" | "audioAccessedAt" | "playbackCompletedAt" | "listenedAt"
  >
): boolean {
  return isLiveKiosApiIdAudition(audition) && isAuditionPlaybackVerified(audition);
}

export interface CharacterWorkflowEvaluation {
  stage: VoiceApprovalWorkflowStage;
  isApprovedAndLocked: boolean;
  hasLiveAudition: boolean;
  hasListenedLiveAudition: boolean;
  hasMockOnlyAuditions: boolean;
  canSelectCandidate: boolean;
  canApproveAndLock: boolean;
  showApprovalButton: boolean;
  showUnlockButton: boolean;
}

/**
 * Pure deterministic evaluator for the 4-stage Voice Approval & Lock workflow:
 *   DRAFT -> AUDITION -> SELECTED -> APPROVED & LOCKED
 *
 * Strictly guarantees:
 * - `APPROVED & LOCKED` is true ONLY when the DB-hydrated `VoiceIdentityBibleEntry`
 *   has `isLocked === true`, `approvedStatus === "approved"`, and a verified `approvedVoiceId`.
 * - Approval button is NEVER active unless the owner generated a live Kiosapi.id audition,
 *   listened to completion, AND explicitly clicked "Pilih Suara Ini".
 * - Locked profiles hide the approval button and expose only the explicit Unlock/Change flow.
 */
export function evaluateCharacterApprovalWorkflow(params: {
  entry: Pick<
    VoiceIdentityBibleEntry,
    "isLocked" | "approvedStatus" | "approvedVoiceId"
  >;
  characterAuditions: readonly AuditionSampleWithUrl[];
  selectedCandidate: SelectedVoiceCandidate | null;
}): CharacterWorkflowEvaluation {
  const { entry, characterAuditions, selectedCandidate } = params;

  const isApprovedAndLocked = Boolean(
    entry.isLocked && entry.approvedStatus === "approved" && entry.approvedVoiceId
  );

  const liveAuditions = characterAuditions.filter(isLiveKiosApiIdAudition);
  const listenedLiveAuditions = liveAuditions.filter(isAuditionPlaybackVerified);
  const hasLiveAudition = liveAuditions.length > 0;
  const hasListenedLiveAudition = listenedLiveAuditions.length > 0;
  const hasMockOnlyAuditions = !hasLiveAudition && characterAuditions.length > 0;

  if (isApprovedAndLocked) {
    return {
      stage: "approved_locked",
      isApprovedAndLocked: true,
      hasLiveAudition,
      hasListenedLiveAudition,
      hasMockOnlyAuditions,
      canSelectCandidate: false,
      canApproveAndLock: false,
      showApprovalButton: false,
      showUnlockButton: true,
    };
  }

  const matchedSelectedAudition = selectedCandidate
    ? listenedLiveAuditions.find(
        (a) =>
          a.id === selectedCandidate.auditionId &&
          a.voiceId === selectedCandidate.voiceId &&
          a.modelId === selectedCandidate.modelId
      ) ?? null
    : null;

  const canSelectCandidate = hasListenedLiveAudition;
  const canApproveAndLock = Boolean(matchedSelectedAudition);
  const stage: VoiceApprovalWorkflowStage = canApproveAndLock
    ? "selected"
    : hasLiveAudition
      ? "audition"
      : "draft";

  return {
    stage,
    isApprovedAndLocked: false,
    hasLiveAudition,
    hasListenedLiveAudition,
    hasMockOnlyAuditions,
    canSelectCandidate,
    canApproveAndLock,
    showApprovalButton: canApproveAndLock,
    showUnlockButton: false,
  };
}

export interface VoiceAuditionErrorDiagnostics {
  provider?: string | null;
  endpoint?: string | null;
  modelId?: string | null;
  httpStatus?: number | null;
  upstreamCode?: string | null;
  requestId?: string | null;
  cfRay?: string | null;
  responseOrigin?: string | null;
  billedCostIdrHeader?: number | null;
  remainingBalanceIdrHeader?: number | null;
  durationMs?: number | null;
  characterSlug?: string | null;
  voiceId?: string | null;
  labelId?: string | null;
  labelEn?: string | null;
  hintId?: string | null;
  hintEn?: string | null;
}

export interface VoiceAuditionErrorPayload {
  error?: string;
  code?: string;
  errorCategory?: string;
  diagnostics?: VoiceAuditionErrorDiagnostics;
}

/**
 * Formats a credential-safe, actionable error banner message for failed Live MP3
 * auditions & production TTS using structured server diagnostics (`httpStatus`, `upstreamCode`,
 * `requestId`, `cfRay`, `modelId`, `durationMs`, `billedCostIdrHeader`, category label, and hint).
 */
export function formatVoiceAuditionErrorMessage(
  payload: VoiceAuditionErrorPayload | null | undefined,
  httpStatus: number,
  lang: "id" | "en"
): string {
  const isId = lang === "id";
  const diag = payload?.diagnostics;
  const categoryLabel = isId ? diag?.labelId : diag?.labelEn;
  const hint = isId ? diag?.hintId : diag?.hintEn;
  const detail = payload?.error || `HTTP ${httpStatus}`;

  const metaParts: string[] = [];
  if (diag?.modelId) metaParts.push(diag.modelId);
  if (diag?.httpStatus) metaParts.push(`HTTP ${diag.httpStatus}`);
  if (diag?.upstreamCode) metaParts.push(`code: ${diag.upstreamCode}`);
  if (diag?.requestId) metaParts.push(`reqId: ${diag.requestId}`);
  if (diag?.cfRay && diag.cfRay !== diag.requestId) {
    metaParts.push(`cf-ray: ${diag.cfRay}`);
  }
  if (typeof diag?.billedCostIdrHeader === "number") {
    metaParts.push(
      `X-Kiosapi-Cost-IDR: Rp ${Math.round(diag.billedCostIdrHeader).toLocaleString("id-ID")}`
    );
  }
  if (typeof diag?.durationMs === "number" && diag.durationMs > 0) {
    metaParts.push(`${diag.durationMs}ms`);
  }

  const head = categoryLabel ? `[${categoryLabel}] ` : "";
  const meta = metaParts.length > 0 ? ` (${metaParts.join(" · ")})` : "";
  const tail = hint ? ` — ${hint}` : "";
  return `${head}${detail}${meta}${tail}`;
}
