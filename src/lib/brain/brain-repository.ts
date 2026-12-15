import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  AdaptiveMemoryStore,
  type BrainMemoryCategory,
  type BrainMemoryEntry,
  type BrainMemoryRevisionRecord,
  type BrainMemorySource,
  type BrainMemoryVerificationStatus,
} from "./adaptive-memory";
import type { ImprovementExperimentRecord } from "./continuous-improvement";
import {
  curateAndDeduplicateDataset,
  HybridLearningEngine,
  type LearningDatasetCategory,
} from "./hybrid-learning-engine";
import {
  KnowledgeEngine,
  type KnowledgeClaimKind,
  type KnowledgeEntry,
  type KnowledgeProvenance,
  type KnowledgeSourceRef,
  type KnowledgeVerificationStatus,
} from "./knowledge-engine";
import type { MultiLayerEvaluationReport } from "./multi-layer-evaluator";
import type { ResourceLedgerSummary } from "./resource-policy";

/**
 * Server-side Supabase persistence adapter for SHAA AI Brain tables
 * (defined in additive migration `20261215000014_shaa_ai_brain_memory_rag_learning.sql`).
 *
 * Gracefully degrades to in-memory stores (`schemaApplied: false`) when migration 000014
 * has not yet been applied to Production Supabase — zero disruption to existing production routes!
 */

export const BRAIN_MIGRATION_FILE =
  "supabase/migrations/20261215000014_shaa_ai_brain_memory_rag_learning.sql" as const;

export interface HydratedBrainStores {
  schemaApplied: boolean;
  memoryStore: AdaptiveMemoryStore;
  knowledgeEngine: KnowledgeEngine;
  learningEngine: HybridLearningEngine;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; message?: unknown };
  const code = typeof rec.code === "string" ? rec.code : "";
  const msg = typeof rec.message === "string" ? rec.message : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|could not find the table/i.test(msg)
  );
}

export class SupabaseBrainRepository {
  /**
   * Loads owner's persisted Adaptive Memory, Knowledge Engine, and RAG index records
   * from Supabase (strictly filtered by verified `ownerId`).
   */
  async hydrateBrainStores(ownerId: string): Promise<HydratedBrainStores> {
    const admin = createSupabaseAdminClient();
    if (!admin) {
      return {
        schemaApplied: false,
        memoryStore: new AdaptiveMemoryStore(),
        knowledgeEngine: new KnowledgeEngine(),
        learningEngine: new HybridLearningEngine(),
      };
    }

    const { data: memRows, error: memErr } = await admin
      .from("brain_memories")
      .select("*")
      .eq("user_id", ownerId)
      .order("updated_at", { ascending: false })
      .limit(200);

    if (memErr) {
      if (isMissingTableError(memErr)) {
        return {
          schemaApplied: false,
          memoryStore: new AdaptiveMemoryStore(),
          knowledgeEngine: new KnowledgeEngine(),
          learningEngine: new HybridLearningEngine(),
        };
      }
      return {
        schemaApplied: false,
        memoryStore: new AdaptiveMemoryStore(),
        knowledgeEngine: new KnowledgeEngine(),
        learningEngine: new HybridLearningEngine(),
      };
    }

    const memories: BrainMemoryEntry[] = ((memRows ?? []) as Array<Record<string, unknown>>).map(
      (r) => ({
        id: String(r.id),
        category: String(r.category) as BrainMemoryCategory,
        memoryKey: String(r.memory_key),
        title: String(r.title),
        content: String(r.content),
        source: String(r.source) as BrainMemorySource,
        confidence: Number(r.confidence ?? 0.8),
        verificationStatus: String(
          r.verification_status
        ) as BrainMemoryVerificationStatus,
        version: Number(r.version ?? 1),
        relatedProjectId:
          typeof r.related_project_id === "string" ? r.related_project_id : null,
        relatedEntitySlug:
          typeof r.related_entity_slug === "string" ? r.related_entity_slug : null,
        tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
        revisionHistory: Array.isArray(r.revision_history)
          ? (r.revision_history as BrainMemoryRevisionRecord[])
          : [],
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })
    );

    const { data: knowRows, error: knowErr } = await admin
      .from("brain_knowledge_entries")
      .select("*")
      .eq("user_id", ownerId)
      .order("updated_at", { ascending: false })
      .limit(250);

    if (knowErr) {
      return {
        schemaApplied: false,
        memoryStore: new AdaptiveMemoryStore(memories),
        knowledgeEngine: new KnowledgeEngine(),
        learningEngine: new HybridLearningEngine(),
      };
    }

    const knowledgeEntries: KnowledgeEntry[] = [];
    const ragRaw: Array<{
      title: string;
      content: string;
      category: LearningDatasetCategory;
      contentType: "entertainment" | "informational" | "shared";
      source: string;
      verified: boolean;
      confidence: number;
      tags: string[];
      relatedProjectId: string | null;
    }> = [];

    for (const r of (knowRows ?? []) as Array<Record<string, unknown>>) {
      const entry: KnowledgeEntry = {
        id: String(r.id),
        topic: String(r.topic),
        claim: String(r.claim),
        claimKind: String(r.claim_kind) as KnowledgeClaimKind,
        verificationStatus: String(
          r.verification_status
        ) as KnowledgeVerificationStatus,
        confidence: Number(r.confidence ?? 0.75),
        sources: Array.isArray(r.sources) ? (r.sources as KnowledgeSourceRef[]) : [],
        provenance:
          r.provenance && typeof r.provenance === "object"
            ? (r.provenance as KnowledgeProvenance)
            : { ingestedBy: "owner_verified" },
        tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
        version: Number(r.version ?? 1),
        contentHash: String(r.content_hash),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
      knowledgeEntries.push(entry);

      if (r.rag_indexed === true && entry.verificationStatus !== "unverified") {
        ragRaw.push({
          title: entry.topic,
          content: entry.claim,
          category: (typeof r.rag_category === "string"
            ? r.rag_category
            : "verified_knowledge") as LearningDatasetCategory,
          contentType: (r.content_type === "entertainment" ||
          r.content_type === "informational"
            ? r.content_type
            : "shared") as "entertainment" | "informational" | "shared",
          source: entry.sources[0]?.url ?? entry.provenance.ingestedBy,
          verified: entry.verificationStatus === "verified",
          confidence: entry.confidence,
          tags: entry.tags,
          relatedProjectId:
            typeof r.related_project_id === "string" ? r.related_project_id : null,
        });
      }
    }

    const curated = curateAndDeduplicateDataset(ragRaw);

    return {
      schemaApplied: true,
      memoryStore: new AdaptiveMemoryStore(memories),
      knowledgeEngine: new KnowledgeEngine(knowledgeEntries),
      learningEngine: new HybridLearningEngine(curated.acceptedRecords),
    };
  }

  async persistMemoryEntry(
    ownerId: string,
    entry: BrainMemoryEntry
  ): Promise<{ persisted: boolean; schemaApplied: boolean }> {
    const admin = createSupabaseAdminClient();
    if (!admin) return { persisted: false, schemaApplied: false };

    const { error } = await admin.from("brain_memories").upsert(
      {
        user_id: ownerId,
        category: entry.category,
        memory_key: entry.memoryKey,
        title: entry.title,
        content: entry.content,
        source: entry.source,
        confidence: entry.confidence,
        verification_status: entry.verificationStatus,
        version: entry.version,
        related_project_id: entry.relatedProjectId,
        related_entity_slug: entry.relatedEntitySlug,
        tags: entry.tags,
        revision_history: entry.revisionHistory,
      },
      { onConflict: "user_id,category,memory_key" }
    );

    if (error) {
      return {
        persisted: false,
        schemaApplied: !isMissingTableError(error),
      };
    }
    return { persisted: true, schemaApplied: true };
  }

  async persistKnowledgeEntry(
    ownerId: string,
    entry: KnowledgeEntry,
    options?: {
      ragIndexed?: boolean;
      ragCategory?: LearningDatasetCategory;
      contentType?: "entertainment" | "informational" | "shared";
      qualityScore?: number;
    }
  ): Promise<{ persisted: boolean; schemaApplied: boolean }> {
    const admin = createSupabaseAdminClient();
    if (!admin) return { persisted: false, schemaApplied: false };

    const { error } = await admin.from("brain_knowledge_entries").upsert(
      {
        user_id: ownerId,
        topic: entry.topic,
        claim: entry.claim,
        claim_kind: entry.claimKind,
        verification_status: entry.verificationStatus,
        confidence: entry.confidence,
        sources: entry.sources,
        provenance: entry.provenance,
        quality_score: options?.qualityScore ?? Math.round(entry.confidence * 100),
        rag_indexed: options?.ragIndexed ?? entry.verificationStatus === "verified",
        rag_category: options?.ragCategory ?? "verified_knowledge",
        content_type: options?.contentType ?? "shared",
        tags: entry.tags,
        content_hash: entry.contentHash,
        version: entry.version,
        related_project_id: entry.provenance.projectId ?? null,
      },
      { onConflict: "user_id,content_hash" }
    );

    if (error) {
      return {
        persisted: false,
        schemaApplied: !isMissingTableError(error),
      };
    }
    return { persisted: true, schemaApplied: true };
  }

  async persistEvaluation(params: {
    ownerId: string;
    projectId?: string | null;
    productionRunId?: string | null;
    fixedModelId: string;
    evaluation: MultiLayerEvaluationReport;
    resourceSummary?: ResourceLedgerSummary | null;
  }): Promise<{ persisted: boolean; schemaApplied: boolean }> {
    const admin = createSupabaseAdminClient();
    if (!admin) return { persisted: false, schemaApplied: false };

    const { error } = await admin.from("brain_evaluations").insert({
      user_id: params.ownerId,
      project_id: params.projectId ?? null,
      production_run_id: params.productionRunId ?? null,
      brain_version: "shaa-ai-brain.v2",
      fixed_model_id: params.fixedModelId,
      overall_passed: params.evaluation.overallPassed,
      composite_score: params.evaluation.compositeScore,
      layer1_deterministic: params.evaluation.layers.deterministic,
      layer2_reasoning: params.evaluation.layers.reasoning,
      layer3_creative: params.evaluation.layers.creative,
      layer4_owner_feedback: params.evaluation.layers.ownerFeedback,
      final_media_evaluation: params.evaluation.finalMediaEvaluation,
      resource_summary: params.resourceSummary ?? null,
    });

    if (error) {
      return {
        persisted: false,
        schemaApplied: !isMissingTableError(error),
      };
    }
    return { persisted: true, schemaApplied: true };
  }

  /**
   * Persists newly created or modified memories & knowledge entries accumulated during
   * a SHAA AI Brain run (never re-writes untouched hydrated rows).
   */
  async persistDirtyBrainState(params: {
    ownerId: string;
    memoryStore: AdaptiveMemoryStore;
    knowledgeEngine: KnowledgeEngine;
    contentType?: "entertainment" | "informational" | "shared";
  }): Promise<{
    memoriesPersisted: number;
    knowledgePersisted: number;
    failedCount: number;
  }> {
    let memoriesPersisted = 0;
    let knowledgePersisted = 0;
    let failedCount = 0;

    for (const mem of params.memoryStore.getDirtyEntries()) {
      const res = await this.persistMemoryEntry(params.ownerId, mem);
      if (res.persisted) {
        memoriesPersisted += 1;
      } else {
        failedCount += 1;
      }
    }

    for (const entry of params.knowledgeEngine.getDirtyEntries()) {
      const res = await this.persistKnowledgeEntry(params.ownerId, entry, {
        contentType: params.contentType ?? "shared",
      });
      if (res.persisted) {
        knowledgePersisted += 1;
      } else {
        failedCount += 1;
      }
    }

    if (failedCount === 0) {
      params.memoryStore.clearDirtyEntries();
      params.knowledgeEngine.clearDirtyEntries();
    }

    return { memoriesPersisted, knowledgePersisted, failedCount };
  }

  async persistLearningExperiment(
    ownerId: string,
    record: ImprovementExperimentRecord
  ): Promise<{ persisted: boolean; schemaApplied: boolean }> {
    const admin = createSupabaseAdminClient();
    if (!admin) return { persisted: false, schemaApplied: false };

    const { error } = await admin.from("brain_learning_experiments").upsert(
      {
        user_id: ownerId,
        experiment_id: record.experimentId,
        title: record.title,
        target_surface: record.targetSurface,
        status: record.status,
        baseline_version: record.baselineVersion,
        promoted_version: record.promotedVersion,
        rollback_target_version: record.rollbackTargetVersion,
        baseline_benchmark: record.baselineBenchmark,
        candidate_benchmark: record.candidateBenchmark,
        regression_passed: record.regressionPassed,
        reason: record.reason,
      },
      { onConflict: "user_id,experiment_id" }
    );

    if (error) {
      return {
        persisted: false,
        schemaApplied: !isMissingTableError(error),
      };
    }
    return { persisted: true, schemaApplied: true };
  }
}
