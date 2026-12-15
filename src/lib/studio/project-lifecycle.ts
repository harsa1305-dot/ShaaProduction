import type { createSupabaseAdminClient } from "@/lib/supabase/server";

export type ProjectLifecycleStatus =
  | "draft"
  | "in_progress"
  | "completed"
  | "failed"
  | "cancelled_archive"
  | "trash";

export type ProjectManagementCategory =
  | "draft"
  | "in_production"
  | "completed"
  | "cancelled_archive"
  | "trash";

export interface LifecycleEpisodeInput {
  id: string;
  projectId: string | null;
  seriesId?: string | null;
  episodeNumber: number;
  status: string;
}

export interface LifecycleRunInput {
  id: string;
  projectId: string;
  episodeId: string | null;
  status: string;
  errorCode: string | null;
  finalVideoAssetId: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface ProjectLifecycleEvaluation {
  projectId: string;
  lifecycleStatus: ProjectLifecycleStatus;
  managementCategory: ProjectManagementCategory;
  /** True strictly when project has active/unfinished production (counted in Dashboard `Proyek Berjalan`). */
  countsAsActiveInProgress: boolean;
  /** True strictly when ALL planned episodes are completed AND at least one verified final asset is persisted. */
  isFullyCompleted: boolean;
  /** True when latest production failed and requires owner action (never considered completed!). */
  requiresAction: boolean;
  hasActiveRun: boolean;
  hasVerifiedFinalAsset: boolean;
  latestFinalVideoAssetId: string | null;
  latestRunCancelled: boolean;
  plannedEpisodesCount: number;
  completedEpisodesCount: number;
  recommendedProjectStage: string;
}

export interface EvaluateProjectLifecycleInput {
  projectId: string;
  stage: string;
  draftArchived: boolean;
  trashedAt: string | null;
  /** Episodes scoped to this project (or its series if evaluating a multi-episode project). */
  episodes: ReadonlyArray<LifecycleEpisodeInput>;
  /** Optional planned total episodes count from `series.target_episodes`. */
  seriesTargetEpisodes?: number | null;
  /** All production runs belonging to this project (newest-first or unsorted). */
  runs: ReadonlyArray<LifecycleRunInput>;
  /**
   * Verified final `video_assets.id` set (`asset_type in ('assembled_episode','short_export')`,
   * `storage_bucket = 'exports'`, non-empty `storage_path`, `file_size_bytes > 0`).
   * A completed run without a verified persisted final asset is NEVER treated as completed!
   */
  validFinalAssetIds: ReadonlySet<string>;
}

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "processing",
  "retrying",
  "needs_reconciliation",
]);

function isCancelledRun(run: LifecycleRunInput): boolean {
  const err = (run.errorCode ?? "").trim().toUpperCase();
  const st = (run.status ?? "").trim().toLowerCase();
  return err === "OWNER_CANCELLED" || st === "cancelled";
}

function isFailedRun(run: LifecycleRunInput): boolean {
  return (run.status ?? "").trim().toLowerCase() === "failed" && !isCancelledRun(run);
}

/**
 * Single-source-of-truth pure lifecycle evaluator shared identically by:
 *   - Dashboard KPI counters (`getStudioDashboardSummary` -> `Proyek Berjalan`)
 *   - Project Management Center (`listOwnerProjectDrafts` -> category tabs)
 *   - Worker & Queue completion sync (`syncProjectLifecycleAfterRunCompletion`)
 *
 * Enforced owner invariants:
 *   1. Active/unfinished production OR remaining unfinished planned episodes => `in_progress` (`Proyek Berjalan`).
 *   2. ALL planned episodes completed AND verified final asset persisted => `completed` (`Selesai`).
 *   3. Failed production => `failed` (`requiresAction: true`), NEVER `completed`.
 *   4. Cancelled production => `cancelled_archive`, NEVER `completed`.
 *   5. Completed run missing persisted final asset => NOT `completed` (remains in progress / requires action).
 */
export function evaluateProjectLifecycle(
  input: EvaluateProjectLifecycleInput
): ProjectLifecycleEvaluation {
  const stage = String(input.stage ?? "create").trim().toLowerCase();
  const sortedRuns = [...input.runs].sort((a, b) =>
    String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))
  );
  const latestRun = sortedRuns[0] ?? null;

  const activeRuns = sortedRuns.filter((r) =>
    ACTIVE_RUN_STATUSES.has(String(r.status ?? "").trim().toLowerCase())
  );
  const verifiedCompletedRuns = sortedRuns.filter(
    (r) =>
      String(r.status ?? "").trim().toLowerCase() === "completed" &&
      typeof r.finalVideoAssetId === "string" &&
      r.finalVideoAssetId.length > 0 &&
      input.validFinalAssetIds.has(r.finalVideoAssetId)
  );
  const latestFinalVideoAssetId = verifiedCompletedRuns[0]?.finalVideoAssetId ?? null;
  const hasVerifiedFinalAsset = Boolean(latestFinalVideoAssetId);
  const hasActiveRun = activeRuns.length > 0;
  const latestRunCancelled = Boolean(latestRun && isCancelledRun(latestRun));
  const latestRunFailed = Boolean(latestRun && isFailedRun(latestRun));

  const projectEpisodes = input.episodes.filter(
    (ep) => ep.projectId === input.projectId || ep.projectId === null
  );
  const plannedEpisodesCount = Math.max(
    projectEpisodes.length,
    typeof input.seriesTargetEpisodes === "number" && input.seriesTargetEpisodes > 0
      ? Math.round(input.seriesTargetEpisodes)
      : 0,
    1
  );

  // Determine how many planned episodes are genuinely completed with persisted final output
  let completedEpisodesCount = 0;
  if (projectEpisodes.length > 0) {
    const completedRunByEpId = new Set(
      verifiedCompletedRuns
        .map((r) => r.episodeId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    );
    for (const ep of projectEpisodes) {
      const epStatusCompleted = String(ep.status ?? "").trim().toLowerCase() === "completed";
      const runMatchedEp = completedRunByEpId.has(ep.id);
      const singleEpisodeHistoricalMatch =
        plannedEpisodesCount === 1 &&
        projectEpisodes.length === 1 &&
        verifiedCompletedRuns.length > 0;
      if (
        runMatchedEp ||
        singleEpisodeHistoricalMatch ||
        (epStatusCompleted && hasVerifiedFinalAsset)
      ) {
        completedEpisodesCount += 1;
      }
    }
  } else if (verifiedCompletedRuns.length > 0) {
    completedEpisodesCount = 1;
  }

  const allPlannedEpisodesCompleted =
    hasVerifiedFinalAsset &&
    completedEpisodesCount >= plannedEpisodesCount &&
    !hasActiveRun;

  // 1. Trashed always stays in Trash
  if (input.trashedAt) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "trash",
      managementCategory: "trash",
      countsAsActiveInProgress: false,
      isFullyCompleted: false,
      requiresAction: false,
      hasActiveRun,
      hasVerifiedFinalAsset,
      latestFinalVideoAssetId,
      latestRunCancelled,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: stage,
    };
  }

  // 2. Active unfinished production ALWAYS keeps project In Progress (`Proyek Berjalan`)
  if (hasActiveRun) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "in_progress",
      managementCategory: "in_production",
      countsAsActiveInProgress: true,
      isFullyCompleted: false,
      requiresAction: false,
      hasActiveRun: true,
      hasVerifiedFinalAsset,
      latestFinalVideoAssetId,
      latestRunCancelled: false,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: "producing",
    };
  }

  // 3. Multi-episode project with remaining unfinished episodes MUST stay In Progress
  if (plannedEpisodesCount > 1 && completedEpisodesCount > 0 && completedEpisodesCount < plannedEpisodesCount) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "in_progress",
      managementCategory: "in_production",
      countsAsActiveInProgress: true,
      isFullyCompleted: false,
      requiresAction: latestRunFailed,
      hasActiveRun: false,
      hasVerifiedFinalAsset,
      latestFinalVideoAssetId,
      latestRunCancelled,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: "producing",
    };
  }

  // 4. All planned episodes completed AND verified final asset persisted => Completed
  if (allPlannedEpisodesCompleted) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "completed",
      managementCategory: "completed",
      countsAsActiveInProgress: false,
      isFullyCompleted: true,
      requiresAction: false,
      hasActiveRun: false,
      hasVerifiedFinalAsset: true,
      latestFinalVideoAssetId,
      latestRunCancelled: false,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: "completed",
    };
  }

  // 5. Failed production => Failed / requires owner action, NEVER completed
  if (latestRunFailed || (stage === "failed" && !hasVerifiedFinalAsset)) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "failed",
      managementCategory: "in_production",
      countsAsActiveInProgress: false,
      isFullyCompleted: false,
      requiresAction: true,
      hasActiveRun: false,
      hasVerifiedFinalAsset,
      latestFinalVideoAssetId,
      latestRunCancelled: false,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: "failed",
    };
  }

  // 6. Cancelled / Archived => Cancelled Archive, NEVER completed
  if (input.draftArchived || latestRunCancelled) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "cancelled_archive",
      managementCategory: "cancelled_archive",
      countsAsActiveInProgress: false,
      isFullyCompleted: false,
      requiresAction: false,
      hasActiveRun: false,
      hasVerifiedFinalAsset,
      latestFinalVideoAssetId,
      latestRunCancelled,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: stage,
    };
  }

  // 7. Planned / Producing / Completed-run-without-final-asset => In Progress (`Proyek Berjalan`)
  const hasCompletedRunMissingAsset = sortedRuns.some(
    (r) =>
      String(r.status ?? "").trim().toLowerCase() === "completed" &&
      (!r.finalVideoAssetId || !input.validFinalAssetIds.has(r.finalVideoAssetId))
  );
  if (
    hasCompletedRunMissingAsset ||
    stage === "producing" ||
    stage === "approval_2" ||
    stage === "production_plan"
  ) {
    return {
      projectId: input.projectId,
      lifecycleStatus: "in_progress",
      managementCategory: "in_production",
      countsAsActiveInProgress: true,
      isFullyCompleted: false,
      requiresAction: hasCompletedRunMissingAsset,
      hasActiveRun: false,
      hasVerifiedFinalAsset,
      latestFinalVideoAssetId,
      latestRunCancelled: false,
      plannedEpisodesCount,
      completedEpisodesCount,
      recommendedProjectStage: stage === "completed" ? "producing" : stage,
    };
  }

  // 8. Pure pre-production Draft (not yet in active production)
  return {
    projectId: input.projectId,
    lifecycleStatus: "draft",
    managementCategory: "draft",
    countsAsActiveInProgress: false,
    isFullyCompleted: false,
    requiresAction: false,
    hasActiveRun: false,
    hasVerifiedFinalAsset,
    latestFinalVideoAssetId,
    latestRunCancelled: false,
    plannedEpisodesCount,
    completedEpisodesCount,
    recommendedProjectStage: stage,
  };
}

/**
 * Idempotent server-side lifecycle synchronization executed after an `assembled_episode`
 * assembly job completes and persists a verified `video_assets` row.
 *
 * Guarantees:
 *   - Marks `parent_production` job completed (`status = 'completed'`, `progress = 100`).
 *   - Marks the completed episode `status = 'completed'`.
 *   - Re-evaluates ALL planned episodes of the project/series via `evaluateProjectLifecycle()`.
 *   - Transitions `projects.stage = 'completed'` ONLY if ALL planned episodes are completed
 *     and verified final assets exist. Multi-episode projects stay in progress until every
 *     planned episode finishes!
 *   - Updates `series.completed_episodes` (and `series.status = 'completed'` once full).
 *   - NEVER mutates `production_runs.completed_at` and NEVER deletes any data.
 */
export async function syncProjectLifecycleAfterRunCompletion(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  params: {
    userId: string;
    projectId: string;
    productionRunId: string;
    episodeId: string | null;
    completedAt: string;
  }
): Promise<{
  projectStageUpdatedTo: string | null;
  completedEpisodeId: string | null;
  seriesUpdated: boolean;
  lifecycle: ProjectLifecycleEvaluation | null;
}> {
  // 1. Complete any still-queued/processing `parent_production` job for this completed run
  await admin
    .from("production_jobs")
    .update({
      status: "completed",
      progress: 100,
      completed_at: params.completedAt,
    })
    .eq("user_id", params.userId)
    .eq("production_run_id", params.productionRunId)
    .eq("job_type", "parent_production")
    .neq("status", "completed");

  // 2. Load project, episodes, runs, and final exports in parallel
  const [projRes, epRes, runsRes, assetsRes] = await Promise.all([
    admin
      .from("projects")
      .select("id, series_id, stage, packaging")
      .eq("user_id", params.userId)
      .eq("id", params.projectId)
      .maybeSingle(),
    admin
      .from("episodes")
      .select("id, series_id, project_id, episode_number, status")
      .eq("user_id", params.userId)
      .eq("project_id", params.projectId),
    admin
      .from("production_runs")
      .select("id, project_id, episode_id, status, error_code, final_video_asset_id, completed_at, created_at")
      .eq("user_id", params.userId)
      .eq("project_id", params.projectId),
    admin
      .from("video_assets")
      .select("id, asset_type, storage_bucket, storage_path, file_size_bytes")
      .eq("user_id", params.userId)
      .eq("project_id", params.projectId)
      .in("asset_type", ["assembled_episode", "short_export"]),
  ]);

  if (projRes.error || !projRes.data) {
    return {
      projectStageUpdatedTo: null,
      completedEpisodeId: null,
      seriesUpdated: false,
      lifecycle: null,
    };
  }

  const projectRow = projRes.data as Record<string, unknown>;
  const seriesId = typeof projectRow.series_id === "string" ? projectRow.series_id : null;
  const projectEpisodes = (Array.isArray(epRes.data) ? epRes.data : []) as Array<Record<string, unknown>>;

  // Resolve target episode: explicit `episodeId`, OR single episode linked to this project
  let targetEpisodeId: string | null = params.episodeId;
  if (!targetEpisodeId && projectEpisodes.length === 1 && typeof projectEpisodes[0]?.id === "string") {
    targetEpisodeId = String(projectEpisodes[0].id);
  }

  let completedEpisodeId: string | null = null;
  if (targetEpisodeId) {
    const { data: updatedEp } = await admin
      .from("episodes")
      .update({ status: "completed" })
      .eq("user_id", params.userId)
      .eq("id", targetEpisodeId)
      .neq("status", "completed")
      .select("id")
      .maybeSingle();
    completedEpisodeId = updatedEp?.id ? String(updatedEp.id) : targetEpisodeId;
  }

  // Load series row + all series episodes if project belongs to a series
  let seriesTargetEpisodes: number | null = null;
  let allSeriesEpisodes: Array<Record<string, unknown>> = projectEpisodes;
  if (seriesId) {
    const [seriesRes, seriesEpRes] = await Promise.all([
      admin
        .from("series")
        .select("id, target_episodes, completed_episodes, status")
        .eq("user_id", params.userId)
        .eq("id", seriesId)
        .maybeSingle(),
      admin
        .from("episodes")
        .select("id, series_id, project_id, episode_number, status")
        .eq("user_id", params.userId)
        .eq("series_id", seriesId),
    ]);
    if (!seriesRes.error && seriesRes.data) {
      const s = seriesRes.data as Record<string, unknown>;
      seriesTargetEpisodes =
        typeof s.target_episodes === "number" && Number.isFinite(s.target_episodes)
          ? Math.max(1, Math.round(s.target_episodes))
          : null;
    }
    if (!seriesEpRes.error && Array.isArray(seriesEpRes.data)) {
      allSeriesEpisodes = seriesEpRes.data as Array<Record<string, unknown>>;
    }
  }

  const validFinalAssetIds = new Set<string>();
  for (const raw of (Array.isArray(assetsRes.data) ? assetsRes.data : []) as Array<Record<string, unknown>>) {
    const id = typeof raw.id === "string" ? raw.id : "";
    const path = typeof raw.storage_path === "string" ? raw.storage_path.trim() : "";
    const bytes = Number(raw.file_size_bytes ?? 0);
    if (id && path.length > 0 && bytes > 0 && raw.storage_bucket === "exports") {
      validFinalAssetIds.add(id);
    }
  }

  const normalizedEpisodes: LifecycleEpisodeInput[] = projectEpisodes.map((ep) => ({
    id: String(ep.id ?? ""),
    projectId: typeof ep.project_id === "string" ? ep.project_id : null,
    seriesId: typeof ep.series_id === "string" ? ep.series_id : null,
    episodeNumber: Number(ep.episode_number ?? 1),
    status: String(ep.id) === targetEpisodeId ? "completed" : String(ep.status ?? "planned"),
  }));

  const normalizedRuns: LifecycleRunInput[] = (
    Array.isArray(runsRes.data) ? runsRes.data : []
  ).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: String(row.id ?? ""),
      projectId: String(row.project_id ?? ""),
      episodeId: typeof row.episode_id === "string" ? row.episode_id : null,
      status: String(row.status ?? ""),
      errorCode: typeof row.error_code === "string" ? row.error_code : null,
      finalVideoAssetId:
        typeof row.final_video_asset_id === "string" ? row.final_video_asset_id : null,
      completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
      createdAt: String(row.created_at ?? ""),
    };
  });

  const pkg =
    projectRow.packaging && typeof projectRow.packaging === "object"
      ? (projectRow.packaging as Record<string, unknown>)
      : {};
  const projectScopedTarget =
    seriesTargetEpisodes !== null && allSeriesEpisodes.length <= projectEpisodes.length
      ? seriesTargetEpisodes
      : projectEpisodes.length > 0
        ? projectEpisodes.length
        : 1;

  const lifecycle = evaluateProjectLifecycle({
    projectId: params.projectId,
    stage: String(projectRow.stage ?? "producing"),
    draftArchived: Boolean(pkg.draftArchived),
    trashedAt: typeof pkg.trashedAt === "string" && pkg.trashedAt.trim() ? pkg.trashedAt : null,
    episodes: normalizedEpisodes,
    seriesTargetEpisodes: projectScopedTarget,
    runs: normalizedRuns,
    validFinalAssetIds,
  });

  let projectStageUpdatedTo: string | null = null;
  if (lifecycle.isFullyCompleted && String(projectRow.stage ?? "") !== "completed") {
    const { data: updatedProj } = await admin
      .from("projects")
      .update({ stage: "completed" })
      .eq("user_id", params.userId)
      .eq("id", params.projectId)
      .select("stage")
      .maybeSingle();
    if (updatedProj?.stage) {
      projectStageUpdatedTo = String(updatedProj.stage);
    }
  }

  let seriesUpdated = false;
  if (seriesId) {
    const completedSeriesEpisodesCount = allSeriesEpisodes.filter(
      (ep) => String(ep.id) === targetEpisodeId || String(ep.status ?? "") === "completed"
    ).length;
    const effectiveTarget = Math.max(1, seriesTargetEpisodes ?? allSeriesEpisodes.length ?? 1);
    const nextSeriesStatus =
      completedSeriesEpisodesCount >= effectiveTarget ? "completed" : "active";
    const { error: seriesErr } = await admin
      .from("series")
      .update({
        completed_episodes: Math.min(effectiveTarget, completedSeriesEpisodesCount),
        status: nextSeriesStatus,
      })
      .eq("user_id", params.userId)
      .eq("id", seriesId);
    seriesUpdated = !seriesErr;
  }

  return {
    projectStageUpdatedTo,
    completedEpisodeId,
    seriesUpdated,
    lifecycle,
  };
}
