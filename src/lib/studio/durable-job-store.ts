import crypto from "node:crypto";
import {
  AI_BRAIN_STAGE_META,
  type AiBrainCheckpointStage,
  type AiBrainStageCheckpoint,
} from "@/lib/brain";
import { sanitizeSecrets } from "@/lib/env";
import { ProviderError } from "@/lib/providers/errors";
import type { AutonomousResearchOutput } from "@/lib/research/types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

/**
 * Zero-SQL-Migration Persistent Checkpoint & Durable Job Store.
 *
 * Stores compact, namespaced job state inside `public.projects.packaging`
 * (`aiBrainJob`, `autonomousResearchJob`, `voiceBatchJob`) with strict
 * read-merge-write semantics so sibling project metadata (cast, visual profile,
 * provider snapshot, informational selection, research records) is NEVER touched.
 *
 * Used identically by:
 *   - Layer 3: Vercel Workflow SDK (`"use workflow"` / `"use step"`) durable background runs
 *   - Layer 2: Step-by-Step Checkpoint HTTP fallback (`action: "step"`)
 */

export type DurableExecutionEngine = "vercel_workflow" | "step_checkpoint";
export type DurableJobStatus = "queued" | "running" | "completed" | "failed";

export interface DurableJobErrorInfo {
  message: string;
  code: string;
  errorCategory: string;
  provider: string;
  modelId: string;
  httpStatus: number;
  failedStage: string;
  resumable: boolean;
}

export interface CompactAutonomousResearchSummary {
  researchPerformed: boolean;
  usedSearxng: boolean;
  searchBackendUsed: string[];
  queriesExecuted: string[];
  pagesReadOk: number;
  verifiedFactsCount: number;
  sourcesCount: number;
  executiveSummary: string;
  llmCostUsd: number;
}

export interface PersistedAiBrainJobResult {
  generated: true;
  generationSource: "deepseek";
  strippedOfficialSlugs: string[];
  billedCostUsd: number;
  billedCostIdr: 0;
  autonomousResearch: CompactAutonomousResearchSummary | null;
  aiBrain: Record<string, unknown>;
  saved: {
    scriptVersion: number;
    scenesSaved: number;
    storyboardsSaved: number;
    environmentsSaved: number;
    newCharactersSaved: number;
  };
}

export interface PersistedAiBrainJob {
  version: 1;
  jobId: string;
  projectId: string;
  ownerId: string;
  executionEngine: DurableExecutionEngine;
  workflowRunId: string | null;
  status: DurableJobStatus;
  currentStage: "research" | AiBrainCheckpointStage;
  stageLabelId: string;
  stageLabelEn: string;
  completedStages: string[];
  totalEstimatedStages: number;
  progressPercent: number;
  enableAutonomousResearch: boolean;
  revisionFeedback: string;
  confirmDeepSeekCall: boolean;
  accumulatedCostUsd: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Intermediate checkpoint kept ONLY while running/resumable; cleared upon completion. */
  checkpoint: AiBrainStageCheckpoint | null;
  autonomousResearchSummary: CompactAutonomousResearchSummary | null;
  /** Full research payload kept ONLY while running/resumable; cleared upon completion. */
  autonomousResearchPayload: AutonomousResearchOutput | null;
  result: PersistedAiBrainJobResult | null;
  error: DurableJobErrorInfo | null;
}

export type PublicAiBrainJob = Omit<
  PersistedAiBrainJob,
  "checkpoint" | "autonomousResearchPayload" | "ownerId"
> & {
  hasResumableCheckpoint: boolean;
};

export interface PersistedAutonomousResearchJob {
  version: 1;
  jobId: string;
  projectId: string;
  ownerId: string;
  executionEngine: DurableExecutionEngine;
  workflowRunId: string | null;
  status: DurableJobStatus;
  forceResearch: boolean;
  stageLabelId: string;
  stageLabelEn: string;
  progressPercent: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  research: AutonomousResearchOutput | null;
  persisted: {
    sourcesSaved: number;
    researchRecordUpdated: boolean;
  } | null;
  error: DurableJobErrorInfo | null;
}

export type PublicAutonomousResearchJob = Omit<
  PersistedAutonomousResearchJob,
  "ownerId"
>;

export interface VoiceBatchLineSpec {
  projectId: string;
  episodeId?: string | null;
  sceneId: string;
  sceneNumber: number;
  productionRunId?: string | null;
  dialogueLineId: string;
  characterSlug: string;
  npcAssignmentId?: string | null;
  text: string;
  language: "id" | "en";
  provider: "kiosapi_id" | "kiosapi";
  modelId: string;
  voiceId?: string;
  startOffsetSeconds: number;
  offsetMs?: number;
  expressive?: {
    emotion?: string;
    speed?: number;
    pauseBeforeMs?: number;
    pauseAfterMs?: number;
    interruptionMode?: "none" | "tight_turn" | "overlap_interrupt";
  };
  maxCapIdr?: number;
  discountPct?: number;
  regenerate?: boolean;
}

export interface VoiceBatchLineOutcome {
  sceneId: string;
  sceneNumber: number;
  dialogueLineId: string;
  characterSlug: string;
  status: "pending" | "processing" | "completed" | "failed";
  audioAssetId: string | null;
  reusedExisting: boolean;
  billedCostIdr: number;
  durationSeconds: number | null;
  errorMessage: string | null;
  errorCode: string | null;
}

export interface PersistedVoiceBatchJob {
  version: 1;
  jobId: string;
  projectId: string;
  ownerId: string;
  scope: "scene" | "episode";
  targetSceneId: string | null;
  executionEngine: DurableExecutionEngine;
  workflowRunId: string | null;
  status: DurableJobStatus;
  provider: "kiosapi_id" | "kiosapi";
  modelId: string;
  totalLines: number;
  nextLineIndex: number;
  completedCount: number;
  reusedCount: number;
  failedCount: number;
  totalBilledCostIdr: number;
  progressPercent: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Remaining specs kept ONLY while running/resumable; cleared when completed. */
  lineSpecs: VoiceBatchLineSpec[] | null;
  outcomes: VoiceBatchLineOutcome[];
  error: DurableJobErrorInfo | null;
}

export type PublicVoiceBatchJob = Omit<
  PersistedVoiceBatchJob,
  "ownerId" | "lineSpecs"
> & {
  hasResumableSpecs: boolean;
};

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

export function createDurableJobId(prefix: "brain" | "research" | "voice"): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`;
}

export function computeAiBrainProgress(
  stage: "research" | AiBrainCheckpointStage,
  completedStages: string[],
  enableAutonomousResearch: boolean
): { progressPercent: number; totalEstimatedStages: number; stageLabelId: string; stageLabelEn: string } {
  const totalEstimatedStages = enableAutonomousResearch ? 6 : 5;
  const meta = AI_BRAIN_STAGE_META[stage] ?? AI_BRAIN_STAGE_META.plan;
  if (stage === "completed") {
    return {
      progressPercent: 100,
      totalEstimatedStages,
      stageLabelId: meta.labelId,
      stageLabelEn: meta.labelEn,
    };
  }
  const doneCount = completedStages.length;
  const pct = Math.max(
    8,
    Math.min(95, Math.round(((doneCount + 0.35) / totalEstimatedStages) * 100))
  );
  return {
    progressPercent: pct,
    totalEstimatedStages,
    stageLabelId: meta.labelId,
    stageLabelEn: meta.labelEn,
  };
}

export function toPublicAiBrainJob(job: PersistedAiBrainJob): PublicAiBrainJob {
  const { checkpoint, autonomousResearchPayload, ownerId, ...rest } = job;
  void autonomousResearchPayload;
  void ownerId;
  return {
    ...rest,
    hasResumableCheckpoint:
      job.status === "failed" &&
      Boolean(job.error?.resumable) &&
      (checkpoint !== null || job.currentStage === "research"),
  };
}

export function toPublicAutonomousResearchJob(
  job: PersistedAutonomousResearchJob
): PublicAutonomousResearchJob {
  const { ownerId, ...rest } = job;
  void ownerId;
  return rest;
}

export function toPublicVoiceBatchJob(
  job: PersistedVoiceBatchJob
): PublicVoiceBatchJob {
  const { ownerId, lineSpecs, ...rest } = job;
  void ownerId;
  return {
    ...rest,
    hasResumableSpecs:
      job.status !== "completed" &&
      Array.isArray(lineSpecs) &&
      lineSpecs.length > 0 &&
      job.nextLineIndex < lineSpecs.length,
  };
}

export type PackagingJobKey =
  | "aiBrainJob"
  | "autonomousResearchJob"
  | "voiceBatchJob";

export class SupabaseDurableJobStore {
  private requireAdmin() {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      throw new ProviderError({
        provider: "supabase",
        code: "CONFIG_ERROR",
        retryable: false,
        message: "Supabase server configuration missing for durable job persistence.",
      });
    }
    return admin;
  }

  async readJob<T>(
    ownerId: string,
    projectId: string,
    key: PackagingJobKey
  ): Promise<T | null> {
    const admin = this.requireAdmin();
    const { data, error } = await admin
      .from("projects")
      .select("packaging")
      .eq("user_id", ownerId)
      .eq("id", projectId)
      .maybeSingle();

    if (error || !data) return null;
    const pkg = asObj(data.packaging);
    const val = pkg[key];
    if (!val || typeof val !== "object" || Array.isArray(val)) return null;
    return val as T;
  }

  async writeJob<T>(
    ownerId: string,
    projectId: string,
    key: PackagingJobKey,
    value: T | null
  ): Promise<void> {
    const admin = this.requireAdmin();
    const { data, error: readErr } = await admin
      .from("projects")
      .select("packaging")
      .eq("user_id", ownerId)
      .eq("id", projectId)
      .maybeSingle();

    if (readErr || !data) {
      throw new ProviderError({
        provider: "supabase",
        code: "VALIDATION_ERROR",
        retryable: false,
        message: `Project '${projectId}' not found while updating durable job '${key}'.`,
      });
    }

    const currentPkg = asObj(data.packaging);
    const nextPkg: Record<string, unknown> = { ...currentPkg };
    if (value === null) {
      delete nextPkg[key];
    } else {
      nextPkg[key] = value;
    }

    const { error: writeErr } = await admin
      .from("projects")
      .update({ packaging: nextPkg })
      .eq("user_id", ownerId)
      .eq("id", projectId);

    if (writeErr) {
      throw new ProviderError({
        provider: "supabase",
        code: "UNKNOWN_ERROR",
        retryable: false,
        message: `Failed to persist durable job checkpoint '${key}': ${sanitizeSecrets(writeErr.message)}`,
      });
    }
  }
}
