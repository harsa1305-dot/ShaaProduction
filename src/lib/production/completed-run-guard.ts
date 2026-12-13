import type { ProductionRunPatch } from "./orchestrator";
import type { ProductionRunRecord } from "./types";

export interface CompletedRunPatchPartition {
  safePatch: ProductionRunPatch;
  skippedFields: string[];
  attemptedConflictingMutation: boolean;
}

const PROTECTED_COMPLETED_PATCH_KEYS: ReadonlyArray<keyof ProductionRunPatch> = [
  "status",
  "stage",
  "completedAt",
  "finalVideoAssetId",
  "startedAt",
  "progress",
  "completedClips",
  "failedClips",
  "reconcilingClips",
  "actualCostUsd",
  "actualCostIdr",
  "subtitleId",
  "approvalId",
  "parentJobId",
  "errorCode",
  "errorMessage",
];

/**
 * Classifies a `ProductionRunPatch` against an already-`completed` `production_runs` row.
 *
 * `completed` is an immutable terminal state enforced by PostgreSQL trigger
 * `protect_production_runs_integrity()`:
 *   - Conflicting status, stage, timestamp, failure, progress, and `final_video_asset_id`
 *     mutations MUST be skipped rather than sent to `UPDATE production_runs`.
 *   - Only explicitly safe post-completion attachments (such as `teaserVideoAssetId` and,
 *     when no conflicting fields accompany it, `diagnostics` for teaser enqueue telemetry)
 *     are allowed through `safePatch`.
 */
export function partitionCompletedRunPatch(
  current: Pick<
    ProductionRunRecord,
    "status" | "completedAt" | "finalVideoAssetId" | "teaserVideoAssetId"
  >,
  patch: ProductionRunPatch
): CompletedRunPatchPartition {
  const skippedFields: string[] = [];

  for (const key of PROTECTED_COMPLETED_PATCH_KEYS) {
    if (patch[key] !== undefined) {
      skippedFields.push(String(key));
    }
  }

  const safePatch: ProductionRunPatch = {};
  if (
    patch.teaserVideoAssetId !== undefined &&
    patch.teaserVideoAssetId !== current.teaserVideoAssetId
  ) {
    safePatch.teaserVideoAssetId = patch.teaserVideoAssetId;
  }

  // Only allow diagnostics updates on a completed run when the caller did not
  // attempt to mutate any protected lifecycle field in the same patch (e.g., teaser enqueue metadata).
  if (patch.diagnostics !== undefined) {
    if (skippedFields.length === 0) {
      safePatch.diagnostics = patch.diagnostics;
    } else {
      skippedFields.push("diagnostics");
    }
  }

  return {
    safePatch,
    skippedFields,
    attemptedConflictingMutation: skippedFields.length > 0,
  };
}

/**
 * Converts a camelCase `ProductionRunPatch` into `public.production_runs` snake_case columns.
 */
export function buildProductionRunUpdatePayload(
  patch: ProductionRunPatch,
  sanitizeErrorMessage: (value: string) => string
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (patch.approvalId !== undefined) payload.approval_id = patch.approvalId;
  if (patch.parentJobId !== undefined) payload.parent_job_id = patch.parentJobId;
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.stage !== undefined) payload.stage = patch.stage;
  if (patch.actualCostUsd !== undefined) payload.actual_cost_usd = patch.actualCostUsd;
  if (patch.actualCostIdr !== undefined) payload.actual_cost_idr = patch.actualCostIdr;
  if (patch.completedClips !== undefined) payload.completed_clips = patch.completedClips;
  if (patch.failedClips !== undefined) payload.failed_clips = patch.failedClips;
  if (patch.reconcilingClips !== undefined) {
    payload.reconciling_clips = patch.reconcilingClips;
  }
  if (patch.progress !== undefined) payload.progress = patch.progress;
  if (patch.finalVideoAssetId !== undefined) {
    payload.final_video_asset_id = patch.finalVideoAssetId;
  }
  if (patch.teaserVideoAssetId !== undefined) {
    payload.teaser_video_asset_id = patch.teaserVideoAssetId;
  }
  if (patch.subtitleId !== undefined) payload.subtitle_id = patch.subtitleId;
  if (patch.diagnostics !== undefined) payload.diagnostics = patch.diagnostics;
  if (patch.errorCode !== undefined) payload.error_code = patch.errorCode;
  if (patch.errorMessage !== undefined) {
    payload.error_message = patch.errorMessage
      ? sanitizeErrorMessage(patch.errorMessage)
      : null;
  }
  if (patch.startedAt !== undefined) payload.started_at = patch.startedAt;
  if (patch.completedAt !== undefined) payload.completed_at = patch.completedAt;
  return payload;
}
