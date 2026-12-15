import crypto from "node:crypto";
import { AdaptiveMemoryStore } from "./adaptive-memory";
import type { ProtectedOwnerControlId } from "./brain-identity";
import {
  HybridLearningEngine,
  type RagBenchmarkCase,
  type RagBenchmarkReport,
  type RawDatasetRecordInput,
} from "./hybrid-learning-engine";
import { authorizeBrainAction } from "./rule-engine";

/**
 * Continuous Self-Improvement Engine for SHAA AI Brain.
 *
 * Executes the strict closed-loop pipeline:
 *   Production Result -> Evaluation -> Error Analysis -> Dataset Curation
 *   -> Sandbox Experiment -> Benchmark vs Baseline -> Regression Testing
 *   -> Validated Promotion (with Versioned Rollback)
 *
 * Hard safety boundaries:
 *   - NEVER modifies primary DeepSeek model, Voice Bible, Voice ID, security rules,
 *     protected provider configs, spending policy, or Production source code.
 *   - NEVER promotes an experiment that fails benchmark or regression checks.
 *   - Every promoted improvement is versioned and immediately reversible via rollback.
 */

export type ImprovementTargetSurface =
  | "rag_knowledge"
  | "learning_memory"
  | "workflow_prompt_proposal"
  | ProtectedOwnerControlId;

export interface ProductionEvaluationSignal {
  runId: string;
  projectId: string;
  contentType: "entertainment" | "informational";
  overallScore: number; // 0..100
  issues: Array<{
    code: string;
    category: "duration" | "style" | "script_quality" | "research" | "continuity" | "audio_video";
    severity: "blocking" | "warning";
    message: string;
    provenFix: string;
  }>;
}

export interface ErrorPatternInsight {
  patternKey: string;
  category: ProductionEvaluationSignal["issues"][number]["category"];
  occurrences: number;
  representativeIssue: string;
  recommendedFixLesson: string;
  confidence: number;
}

export interface ImprovementExperimentProposal {
  experimentId: string;
  title: string;
  targetSurface: ImprovementTargetSurface;
  hypothesis: string;
  datasetCandidates: RawDatasetRecordInput[];
  workflowSuggestion?: string | null;
  benchmarkCases: RagBenchmarkCase[];
  regressionChecks: Array<{
    checkId: string;
    description: string;
    passed: boolean;
  }>;
}

export interface ImprovementExperimentRecord {
  experimentId: string;
  title: string;
  targetSurface: ImprovementTargetSurface;
  status: "promoted" | "rejected_protected_surface" | "rejected_benchmark_or_regression" | "rejected_no_valid_data" | "rolled_back";
  baselineVersion: number;
  promotedVersion: number | null;
  baselineBenchmark: RagBenchmarkReport | null;
  candidateBenchmark: RagBenchmarkReport | null;
  regressionPassed: boolean;
  reason: string;
  rollbackTargetVersion: number;
  executedAt: string;
}

/**
 * Step 1–2: Analyzes production evaluation signals to surface recurring failure patterns
 * and concrete proven fix lessons.
 */
export function analyzeProductionErrors(
  signals: ProductionEvaluationSignal[]
): ErrorPatternInsight[] {
  const buckets = new Map<
    string,
    {
      category: ProductionEvaluationSignal["issues"][number]["category"];
      count: number;
      issue: string;
      fix: string;
    }
  >();

  for (const sig of signals) {
    for (const iss of sig.issues) {
      const key = `${iss.category}:${iss.code.trim().toLowerCase()}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        buckets.set(key, {
          category: iss.category,
          count: 1,
          issue: iss.message.trim(),
          fix: iss.provenFix.trim(),
        });
      }
    }
  }

  return [...buckets.entries()]
    .map(([patternKey, info]) => ({
      patternKey,
      category: info.category,
      occurrences: info.count,
      representativeIssue: info.issue,
      recommendedFixLesson: info.fix,
      confidence: Math.min(0.95, Math.round((0.62 + info.count * 0.1) * 100) / 100),
    }))
    .sort((a, b) => b.occurrences - a.occurrences);
}

/**
 * Converts validated error-analysis patterns into curated dataset candidates for RAG + Learning Memory.
 */
export function buildLessonCandidatesFromErrors(
  insights: ErrorPatternInsight[],
  contentType: "entertainment" | "informational" | "shared" = "shared",
  projectId: string | null = null
): RawDatasetRecordInput[] {
  return insights
    .filter((ins) => ins.recommendedFixLesson.length >= 24)
    .map((ins) => ({
      title: `Validated Production Lesson (${ins.patternKey})`,
      content: `Recurring issue observed (${ins.occurrences}x): ${ins.representativeIssue}. Verified resolution: ${ins.recommendedFixLesson}`,
      category: "failure_lesson" as const,
      contentType,
      source: "shaa_evaluation_error_analysis",
      verified: true,
      confidence: ins.confidence,
      tags: ["lesson", ins.category, ins.patternKey],
      relatedProjectId: projectId,
    }));
}

export class ContinuousImprovementEngine {
  private readonly learningEngine: HybridLearningEngine;
  private readonly memoryStore: AdaptiveMemoryStore;
  private readonly experiments: ImprovementExperimentRecord[] = [];

  constructor(deps: {
    learningEngine: HybridLearningEngine;
    memoryStore: AdaptiveMemoryStore;
  }) {
    this.learningEngine = deps.learningEngine;
    this.memoryStore = deps.memoryStore;
  }

  /**
   * Executes one bounded, sandboxed Continuous Self-Improvement cycle:
   *   1. Enforces Rule Engine protected surface boundary (blocks model/voice/security/code mutation!).
   *   2. Runs sandboxed regression checks.
   *   3. Runs RAG curation + deduplication + benchmark vs baseline.
   *   4. Promotes ONLY if benchmark & regression tests pass; logs Learning Memory with rollback handle.
   */
  runValidatedExperiment(
    proposal: ImprovementExperimentProposal,
    nowIso: string = new Date().toISOString()
  ): ImprovementExperimentRecord {
    const baselineVersion = this.learningEngine.version;

    // Hard boundary check against Protected Owner Controls!
    const allowedAutonomousSurfaces = new Set<string>([
      "rag_knowledge",
      "learning_memory",
      "workflow_prompt_proposal",
    ]);

    if (!allowedAutonomousSurfaces.has(proposal.targetSurface)) {
      const auth = authorizeBrainAction({
        action: proposal.targetSurface as ProtectedOwnerControlId,
        actor: "ai_brain_autonomous",
      });
      const rejected: ImprovementExperimentRecord = {
        experimentId: proposal.experimentId,
        title: proposal.title,
        targetSurface: proposal.targetSurface,
        status: "rejected_protected_surface",
        baselineVersion,
        promotedVersion: null,
        baselineBenchmark: null,
        candidateBenchmark: null,
        regressionPassed: false,
        reason: auth.reason,
        rollbackTargetVersion: baselineVersion,
        executedAt: nowIso,
      };
      this.experiments.push(rejected);
      return rejected;
    }

    const failedRegressions = proposal.regressionChecks.filter((r) => !r.passed);
    if (failedRegressions.length > 0) {
      const rejected: ImprovementExperimentRecord = {
        experimentId: proposal.experimentId,
        title: proposal.title,
        targetSurface: proposal.targetSurface,
        status: "rejected_benchmark_or_regression",
        baselineVersion,
        promotedVersion: null,
        baselineBenchmark: null,
        candidateBenchmark: null,
        regressionPassed: false,
        reason: `Sandbox regression testing failed (${failedRegressions.map((r) => r.checkId).join(", ")}). Promotion blocked.`,
        rollbackTargetVersion: baselineVersion,
        executedAt: nowIso,
      };
      this.experiments.push(rejected);
      return rejected;
    }

    // Attempt sandboxed promotion into HybridLearningEngine (which benchmarks candidate vs baseline)
    const promotion = this.learningEngine.promoteCuratedBatch({
      rawRecords: proposal.datasetCandidates,
      benchmarkCases: proposal.benchmarkCases,
      note: `Experiment ${proposal.experimentId}: ${proposal.title}`,
      nowIso,
    });

    if (!promotion.promoted) {
      const isRegression =
        promotion.baselineBenchmark !== null &&
        promotion.candidateBenchmark !== null &&
        promotion.candidateBenchmark.hitRate < promotion.baselineBenchmark.hitRate;
      const rejected: ImprovementExperimentRecord = {
        experimentId: proposal.experimentId,
        title: proposal.title,
        targetSurface: proposal.targetSurface,
        status: isRegression
          ? "rejected_benchmark_or_regression"
          : "rejected_no_valid_data",
        baselineVersion,
        promotedVersion: null,
        baselineBenchmark: promotion.baselineBenchmark,
        candidateBenchmark: promotion.candidateBenchmark,
        regressionPassed: !isRegression,
        reason: promotion.reason,
        rollbackTargetVersion: baselineVersion,
        executedAt: nowIso,
      };
      this.experiments.push(rejected);
      return rejected;
    }

    // Record validated outcome inside Learning Memory (never touches Owner Preference!)
    const memKey = `experiment:${proposal.experimentId}`;
    this.memoryStore.writeMemory({
      category: "learning",
      memoryKey: memKey,
      title: `Promoted Improvement: ${proposal.title}`,
      content: `${proposal.hypothesis} | Promoted ${promotion.curationReport.curatedValidCount} validated lesson(s) to RAG v${promotion.newVersion}${
        proposal.workflowSuggestion
          ? ` | Suggested workflow refinement (owner reviewable): ${proposal.workflowSuggestion}`
          : ""
      }`,
      source: "evaluation_learning",
      confidence: 0.9,
      verificationStatus: "verified",
      actor: "ai_brain",
      tags: ["self_improvement", "promoted", proposal.targetSurface],
      changeReason: `Validated experiment ${proposal.experimentId} promoted cleanly`,
      nowIso,
    });

    const record: ImprovementExperimentRecord = {
      experimentId: proposal.experimentId,
      title: proposal.title,
      targetSurface: proposal.targetSurface,
      status: "promoted",
      baselineVersion,
      promotedVersion: promotion.newVersion,
      baselineBenchmark: promotion.baselineBenchmark,
      candidateBenchmark: promotion.candidateBenchmark,
      regressionPassed: true,
      reason: promotion.reason,
      rollbackTargetVersion: baselineVersion,
      executedAt: nowIso,
    };
    this.experiments.push(record);
    return record;
  }

  /**
   * Rolls back a previously promoted improvement cleanly to its exact pre-promotion baseline version.
   */
  rollbackExperiment(experimentId: string, nowIso: string = new Date().toISOString()): {
    rolledBack: boolean;
    activeRagVersion: number;
    reason: string;
  } {
    const exp = this.experiments.find((e) => e.experimentId === experimentId);
    if (!exp || exp.status !== "promoted") {
      return {
        rolledBack: false,
        activeRagVersion: this.learningEngine.version,
        reason: `Promoted experiment '${experimentId}' not found or already rolled back.`,
      };
    }

    const rb = this.learningEngine.rollbackToVersion(exp.rollbackTargetVersion);
    if (rb.rolledBack) {
      exp.status = "rolled_back";
      this.memoryStore.writeMemory({
        category: "learning",
        memoryKey: `experiment:${experimentId}`,
        title: `Rolled Back Improvement: ${exp.title}`,
        content: `Rolled back RAG index from v${exp.promotedVersion} to baseline v${exp.rollbackTargetVersion}.`,
        source: "evaluation_learning",
        confidence: 1,
        verificationStatus: "verified",
        actor: "ai_brain",
        changeReason: `Rollback executed for experiment ${experimentId}`,
        nowIso,
      });
    }

    return {
      rolledBack: rb.rolledBack,
      activeRagVersion: rb.activeVersion,
      reason: rb.reason,
    };
  }

  getExperimentHistory(): ImprovementExperimentRecord[] {
    return [...this.experiments];
  }

  static makeExperimentId(slug: string): string {
    const clean = slug.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 32);
    const suffix = crypto.createHash("sha256").update(`${slug}:${Date.now()}`).digest("hex").slice(0, 6);
    return `exp_${clean}_${suffix}`;
  }
}
