import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET as brainGet, POST as brainPost } from "@/app/api/brain/route";
import { GET as healthGet } from "@/app/api/health/route";
import {
  AdaptiveMemoryStore,
  analyzeProductionErrors,
  assertFixedModelCompliance,
  assessRiskAdaptiveResearchPlan,
  authorizeBrainAction,
  BRAIN_INTERNAL_MODES,
  BRAIN_MIGRATION_FILE,
  BRAIN_STAGE_OUTPUT_BUDGETS,
  BrainResourceLedger,
  buildLessonCandidatesFromErrors,
  buildOwnerModelMigrationPlan,
  buildRecoveryStrategy,
  compareMultiSourceEvidence,
  computeAnalysisFingerprint,
  ContinuousImprovementEngine,
  createFixedModelGuardedAdapter,
  curateAndDeduplicateDataset,
  diagnoseFailureCause,
  evaluateCompletedAssetProtectionRules,
  evaluateFinalRenderedMedia,
  evaluatePreProductionRules,
  evaluateResearchStoppingCriteria,
  evaluateStrictDuration,
  executeWithAutonomousBoundedRecovery,
  HybridLearningEngine,
  KnowledgeEngine,
  PROTECTED_OWNER_CONTROLS,
  resolveFixedBrainModelIdentity,
  runDeepSeekAiBrain,
  SHAA_AI_BRAIN_IDENTITY,
  validateDatasetRecord,
  type BrainScriptDraft,
  type BrainSelfCritique,
  type BrainUnderstandReasonPlan,
} from "@/lib/brain";
import type { ProjectSummaryRecord, StructuredStoryOutput } from "@/lib/creative";
import { UNLIMITED_OWNER_SPENDING_CONTROLS } from "@/lib/billing";
import { ProviderError } from "@/lib/providers/errors";
import {
  createSumopodAdapter,
  type DeepSeekCompletionResult,
} from "@/lib/providers/sumopod-deepseek";

function makeProject(
  overrides: Partial<ProjectSummaryRecord> = {}
): ProjectSummaryRecord {
  return {
    id: "proj-brain-v2-001",
    seriesId: null,
    seriesTitle: null,
    episodeId: "ep-brain-v2-001",
    episodeNumber: 1,
    episodeTitle: "Episode 1",
    title: "Rahasia Perpustakaan Aleksandria",
    contentType: "informational",
    genres: ["History"],
    informationalCategory: "History",
    presentationStyle: "documentary",
    platform: "tiktok",
    aspectRatio: "9:16",
    targetResolution: "1080p",
    generationResolution: "768P",
    targetDurationSeconds: 30,
    dialogueLanguage: "id",
    endingType: "complete",
    presenterSlug: "neoz",
    presenterSlugs: ["neoz", "vara"],
    mainCastSlugs: ["neoz", "vara"],
    ideaPrompt:
      "Jelaskan bagaimana Perpustakaan Aleksandria mengumpulkan naskah kuno dan penyebab kehancurannya bertahap.",
    stage: "creative_review",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

function makeMockMeta(costUsd = 0.0006): DeepSeekCompletionResult {
  return {
    id: "sumopod_brain_v2_mock",
    model: resolveFixedBrainModelIdentity().modelId,
    content: "{}",
    reasoningContent: null,
    toolCalls: [],
    finishReason: "stop",
    durationMs: 240,
    usage: {
      promptTokens: 800,
      cachedPromptTokens: 480,
      completionTokens: 400,
      totalTokens: 1200,
      estimatedCostUsd: costUsd,
    },
  };
}

describe("Phase 23 — SHAA AI Brain Complete Architecture ($0.00 Zero Paid API Calls)", () => {
  // =========================================================================
  // 1. FINAL AI BRAIN IDENTITY & SINGLE CENTRAL INTELLIGENCE (6 MODES)
  // =========================================================================
  it("1. enforces canonical SHAA AI Brain Identity and 6 internal work modes of ONE central DeepSeek Brain", () => {
    expect(SHAA_AI_BRAIN_IDENTITY.system).toBe("SHAA AI Brain");
    expect(SHAA_AI_BRAIN_IDENTITY.primaryModelFamily).toBe("DeepSeek");
    expect(SHAA_AI_BRAIN_IDENTITY.modelStrategy).toBe("FIXED");
    expect(SHAA_AI_BRAIN_IDENTITY.resourceManagement).toBe("MAXIMUM_INTELLIGENCE");
    expect(SHAA_AI_BRAIN_IDENTITY.autonomy).toBe("FULL_AUTONOMY");
    expect(SHAA_AI_BRAIN_IDENTITY.reasoning).toBe("DEEP_REASONING");
    expect(SHAA_AI_BRAIN_IDENTITY.learning).toBe("HYBRID_DATASET_LEARNING");
    expect(SHAA_AI_BRAIN_IDENTITY.memory).toBe("ADAPTIVE_PERSISTENT_MEMORY");
    expect(SHAA_AI_BRAIN_IDENTITY.research).toBe("RISK_ADAPTIVE_RESEARCH");
    expect(SHAA_AI_BRAIN_IDENTITY.improvement).toBe("CONTINUOUS_SELF_IMPROVEMENT");
    expect(SHAA_AI_BRAIN_IDENTITY.specialization).toBe("SINGLE_BRAIN");
    expect(SHAA_AI_BRAIN_IDENTITY.qualityEvaluation).toBe("MULTI_LAYER_EVALUATION");
    expect(SHAA_AI_BRAIN_IDENTITY.conflictResolution).toBe("MULTI_SOURCE_COMPARISON");
    expect(SHAA_AI_BRAIN_IDENTITY.failureRecovery).toBe("AUTONOMOUS_BOUNDED_RECOVERY");
    expect(SHAA_AI_BRAIN_IDENTITY.duration).toBe("STRICT_DURATION");

    expect(BRAIN_INTERNAL_MODES.map((m) => m.id)).toEqual([
      "research",
      "reasoning",
      "writing",
      "director",
      "critic",
      "learning",
    ]);
    expect(
      BRAIN_INTERNAL_MODES.every(
        (m) => m.usesSingleFixedModel === true && m.isIndependentAgent === false
      )
    ).toBe(true);
  });

  // =========================================================================
  // 2. FIXED MODEL STRATEGY & NO AUTOMATIC FALLBACK
  // =========================================================================
  it("2. enforces Fixed Model Strategy with ZERO automatic model switch or fallback and explicit owner migration workflow", async () => {
    const locked = resolveFixedBrainModelIdentity({
      DEEPSEEK_API_KEY: "sk-test-fixed-model",
      DEEPSEEK_MODEL: "deepseek-v4-flash",
    });
    expect(locked.provider).toBe("sumopod");
    expect(locked.modelId).toBe("deepseek-v4-flash");
    expect(locked.automaticModelSwitchAllowed).toBe(false);
    expect(locked.automaticFallbackAllowed).toBe(false);

    // Reject unauthorized provider or model swap
    expect(() =>
      assertFixedModelCompliance({
        requestedProvider: "openai",
        identity: locked,
      })
    ).toThrow(/Fixed Model Policy violation/);

    expect(() =>
      assertFixedModelCompliance({
        requestedModelId: "deepseek-r1-auto-upgrade",
        identity: locked,
      })
    ).toThrow(/Automatic model switching and fallback are disabled/);

    // Guarded adapter rejects model override & propagates unavailable errors without fallback
    const rawMock = {
      createStructuredJsonCompletion: vi.fn().mockRejectedValueOnce(
        new ProviderError({
          provider: "sumopod",
          code: "UPSTREAM_UNAVAILABLE",
          retryable: false,
          message: "Fixed DeepSeek model temporarily unavailable.",
        })
      ),
    };
    const guarded = createFixedModelGuardedAdapter(rawMock, locked);

    await expect(
      guarded.createStructuredJsonCompletion(
        { messages: [{ role: "user", content: "hi" }], model: "gpt-4o" },
        { parse: (v: unknown) => v } as never
      )
    ).rejects.toThrow(/Fixed Model Policy violation/);
    expect(rawMock.createStructuredJsonCompletion).not.toHaveBeenCalled();

    // Unavailable model stops cleanly without switching models
    await expect(
      guarded.createStructuredJsonCompletion(
        { messages: [{ role: "user", content: "hi" }] },
        { parse: (v: unknown) => v } as never
      )
    ).rejects.toThrow(/temporarily unavailable/);
    expect(rawMock.createStructuredJsonCompletion).toHaveBeenCalledTimes(1);

    // SumopodDeepSeekAdapter itself also refuses runtime model swap
    const mockFetch = vi.fn<typeof fetch>();
    const adapter = createSumopodAdapter({
      apiKey: "sk-test-fixed-adapter",
      model: "deepseek-v4-flash",
      fetchImpl: mockFetch,
    });
    await expect(
      adapter.createChatCompletion({
        messages: [{ role: "user", content: "test" }],
        model: "deepseek-other-model",
      })
    ).rejects.toThrow(/Fixed Model Policy violation/);
    expect(mockFetch).not.toHaveBeenCalled();

    // Owner Model Migration Plan requires benchmarks + positive delta + 0 regressions + owner approval
    const blockedMig = buildOwnerModelMigrationPlan({
      candidateProvider: "sumopod",
      candidateModelId: "deepseek-v5-candidate",
      benchmarkResults: [
        { caseId: "c1", baselineScore: 85, candidateScore: 92, baselineDurationMs: 1200, candidateDurationMs: 1100, safetyRegressions: 0 },
        { caseId: "c2", baselineScore: 84, candidateScore: 90, baselineDurationMs: 1200, candidateDurationMs: 1150, safetyRegressions: 0 },
        { caseId: "c3", baselineScore: 86, candidateScore: 91, baselineDurationMs: 1300, candidateDurationMs: 1200, safetyRegressions: 0 },
      ],
      ownerApproved: false,
      currentModel: locked,
    });
    expect(blockedMig.readyForOwnerPromotion).toBe(false);
    expect(blockedMig.plan.status).toBe("benchmarked");
    expect(blockedMig.plan.rollbackTarget.modelId).toBe("deepseek-v4-flash");

    const approvedMig = buildOwnerModelMigrationPlan({
      candidateProvider: "sumopod",
      candidateModelId: "deepseek-v5-candidate",
      benchmarkResults: blockedMig.plan.benchmarkResults,
      ownerApproved: true,
      currentModel: locked,
    });
    expect(approvedMig.readyForOwnerPromotion).toBe(true);
    expect(approvedMig.plan.status).toBe("approved_by_owner");
  });

  // =========================================================================
  // 3. MAXIMUM INTELLIGENCE RESOURCE POLICY & SPENDING AUTHORIZATION
  // =========================================================================
  it("3. enforces Maximum Intelligence loop bounds, duplicate-analysis blocking, spending auth, and telemetry", () => {
    // Unauthorized execution blocked cleanly
    const unauthLedger = new BrainResourceLedger({
      ownerAuthorizationConfirmed: false,
    });
    expect(() =>
      unauthLedger.assertCanExecuteStep({
        mode: "reasoning",
        stage: "plan",
        analysisFingerprint: computeAnalysisFingerprint("reasoning", "plan", "abc"),
      })
    ).toThrow(/Owner spending authorization not confirmed/);

    // Authorized execution tracks usage, blocks duplicate identical analysis, and enforces loop/ceiling limits
    const ledger = new BrainResourceLedger({
      ownerAuthorizationConfirmed: true,
      config: {
        maxTotalModeInvocations: 2,
        sessionAuthorizedMaxUsd: 0.005,
        spendingPolicy: UNLIMITED_OWNER_SPENDING_CONTROLS,
      },
    });

    const fp1 = computeAnalysisFingerprint("reasoning", "plan", "same-input");
    expect(
      ledger.assertCanExecuteStep({ mode: "reasoning", stage: "plan", analysisFingerprint: fp1 }).allowed
    ).toBe(true);
    ledger.recordUsage({
      mode: "reasoning",
      stage: "plan",
      attempt: 1,
      modelId: "deepseek-v4-flash",
      promptTokens: 1000,
      cachedPromptTokens: 600,
      completionTokens: 400,
      totalTokens: 1400,
      estimatedCostUsd: 0.002,
      actualCostUsd: null,
      durationMs: 300,
      analysisFingerprint: fp1,
    });

    // Identical analysis without new input is blocked!
    expect(() =>
      ledger.assertCanExecuteStep({ mode: "reasoning", stage: "plan", analysisFingerprint: fp1 })
    ).toThrow(/Duplicate analysis blocked/);

    // Session authorization ceiling respected
    const fp2 = computeAnalysisFingerprint("writing", "draft", "new-input");
    expect(() =>
      ledger.assertCanExecuteStep({
        mode: "writing",
        stage: "draft",
        analysisFingerprint: fp2,
        projectedAdditionalUsd: 0.004,
      })
    ).toThrow(/Session authorization ceiling reached/);

    const summary = ledger.summarize();
    expect(summary.policyName).toBe("MAXIMUM_INTELLIGENCE");
    expect(summary.ownerSpendingMode).toBe("unlimited");
    expect(summary.duplicateAnalysisBlockedCount).toBe(1);
    expect(summary.perModeBreakdown.reasoning.invocations).toBe(1);
    expect(summary.totalTokens).toBe(1400);
  });

  // =========================================================================
  // 4. DETERMINISTIC RULE ENGINE & PROTECTED OWNER CONTROLS
  // =========================================================================
  it("4. separates autonomous creative actions from Protected Owner Controls and guards completed assets", () => {
    expect(
      authorizeBrainAction({ action: "plan_story", actor: "ai_brain_autonomous" }).allowed
    ).toBe(true);
    expect(
      authorizeBrainAction({ action: "select_supporting_mascots", actor: "ai_brain_autonomous" }).allowed
    ).toBe(true);
    expect(
      authorizeBrainAction({ action: "direct_scene_voice_emotion", actor: "ai_brain_autonomous" }).allowed
    ).toBe(true);

    // Every single Protected Owner Control MUST be blocked for autonomous AI!
    for (const control of PROTECTED_OWNER_CONTROLS) {
      const dec = authorizeBrainAction({
        action: control,
        actor: "ai_brain_autonomous",
      });
      expect(dec.allowed).toBe(false);
      expect(dec.classification).toBe("protected_owner_control");
      expect(dec.requiresExplicitOwnerApproval).toBe(true);
    }

    // Production code self-modification is ALWAYS prohibited
    expect(
      authorizeBrainAction({
        action: "production_code_self_modification",
        actor: "verified_owner",
        explicitOwnerApproval: true,
      }).allowed
    ).toBe(false);

    // Explicit verified owner approval unlocks legitimate protected controls (e.g. model_switch)
    expect(
      authorizeBrainAction({
        action: "model_switch",
        actor: "verified_owner",
        explicitOwnerApproval: true,
      }).allowed
    ).toBe(true);

    // Completed asset protection blocks reversion & unauthorized delete
    const assetGuard = evaluateCompletedAssetProtectionRules({
      currentStatus: "completed",
      currentCompletedAt: "2026-12-15T00:00:00Z",
      proposedStatus: "processing",
      proposedCompletedAt: null,
      requestedDelete: true,
      explicitOwnerApproval: false,
    });
    expect(assetGuard.passed).toBe(false);
    expect(assetGuard.blockingViolations.length).toBe(3);

    // Pre-production deterministic checks catch missing owner auth & missing confirmation
    const preProd = evaluatePreProductionRules({
      project: makeProject(),
      ownerAuthenticated: false,
      executionMode: "live_deepseek",
      confirmDeepSeekCall: false,
      fixedModelConfigured: false,
    });
    expect(preProd.passed).toBe(false);
    expect(preProd.blockingViolations.length).toBe(3);
  });

  // =========================================================================
  // 5. KNOWLEDGE ENGINE & RISK-ADAPTIVE RESEARCH
  // =========================================================================
  it("5. validates Knowledge Engine provenance/conflict detection and Risk-Adaptive Research depth + stopping criteria", () => {
    const ke = new KnowledgeEngine();

    // Reject fabricated/placeholder source URL
    const fakeRes = ke.upsertEntry({
      topic: "Gunung Olympus",
      claim: "Gunung Olympus memiliki ketinggian 2917 meter di Yunani.",
      claimKind: "fact",
      verificationStatus: "verified",
      confidence: 0.9,
      sources: [
        {
          title: "Fake Source",
          url: "https://placeholder.invalid/olympus",
          publisher: "Fake",
          accessedAt: "2026-12-15T00:00:00Z",
        },
      ],
      provenance: { ingestedBy: "autonomous_research" },
    });
    expect(fakeRes.accepted).toBe(false);

    // Accept real verifiable sources and detect numeric contradiction automatically!
    const real1 = ke.upsertEntry({
      topic: "Gunung Olympus",
      claim: "Gunung Olympus memiliki ketinggian puncak 2917 meter di Yunani.",
      claimKind: "fact",
      verificationStatus: "verified",
      confidence: 0.92,
      sources: [
        {
          title: "Britannica Mount Olympus",
          url: "https://www.britannica.com/place/Mount-Olympus-mountain-Greece",
          publisher: "Britannica",
          accessedAt: "2026-12-15T00:00:00Z",
        },
      ],
      provenance: { ingestedBy: "autonomous_research" },
    });
    expect(real1.accepted).toBe(true);
    expect(real1.entry?.verificationStatus).toBe("verified");

    const conflicting = ke.upsertEntry({
      topic: "Gunung Olympus",
      claim: "Gunung Olympus memiliki ketinggian puncak 3500 meter di Yunani.",
      claimKind: "fact",
      verificationStatus: "supported",
      confidence: 0.75,
      sources: [
        {
          title: "Blog Geografi",
          url: "https://blog-geografi.example.org/olympus",
          publisher: "Blog",
          accessedAt: "2026-12-15T00:00:00Z",
        },
      ],
      provenance: { ingestedBy: "autonomous_research" },
    });
    expect(conflicting.accepted).toBe(true);
    expect(conflicting.conflictsDetected.length).toBe(1);
    expect(conflicting.entry?.verificationStatus).toBe("disputed");

    // Risk-Adaptive Research selects deep_investigative for complex high-risk documentary vs none_creative for Entertainment
    const entPlan = assessRiskAdaptiveResearchPlan({
      topic: "Surat Terakhir di Pelabuhan Senja",
      ideaPrompt: "Drama hangat Neoz dan Vara di dermaga kayu.",
      contentType: "entertainment",
      targetDurationSeconds: 180,
    });
    expect(entPlan.depthTier).toBe("none_creative");
    expect(entPlan.shouldExecuteWebResearch).toBe(false);

    const docPlan = assessRiskAdaptiveResearchPlan({
      topic: "Sejarah Kontroversi Reaktor Nuklir Terbaru 2026",
      ideaPrompt: "Investigasi risiko keselamatan dan perdebatan ilmiah reaktor fusi modern 2026.",
      contentType: "informational",
      targetDurationSeconds: 300,
      informationalSelection: {
        selectionMode: "manual",
        primaryCategory: "Science",
        supportingCategories: ["Technology", "History"],
        primaryPresentationStyle: "investigative",
        supportingPresentationStyle: "documentary",
        aiRecommendation: null,
        ownerOverridden: false,
      },
    });
    expect(docPlan.depthTier).toBe("deep_investigative");
    expect(docPlan.requirements.minIndependentSources).toBe(3);
    expect(docPlan.requirements.requireRefutingEvidenceCheck).toBe(true);

    // Multi-Source Comparison classifies verified vs disputed honestly
    const verifiedCmp = compareMultiSourceEvidence({
      claim: "Mount Olympus rises to 2,917 meters.",
      sources: [
        { url: "https://www.britannica.com/place/Mount-Olympus", title: "Britannica", stance: "supports" },
        { url: "https://en.wikipedia.org/wiki/Mount_Olympus", title: "Wikipedia", stance: "supports" },
      ],
    });
    expect(verifiedCmp.status).toBe("verified");
    expect(verifiedCmp.conflictDetected).toBe(false);

    const disputedCmp = compareMultiSourceEvidence({
      claim: "Perpustakaan Aleksandria hancur dalam satu malam saja.",
      sources: [
        { url: "https://example.org/claim-a", title: "Article A", stance: "supports" },
        { url: "https://www.britannica.com/topic/Library-of-Alexandria", title: "Britannica", stance: "refutes" },
      ],
    });
    expect(disputedCmp.status).toBe("disputed");
    expect(disputedCmp.conflictDetected).toBe(true);

    // Stopping criteria halt when target confidence & sources reached OR zero new evidence
    const stopOk = evaluateResearchStoppingCriteria({
      plan: docPlan,
      iterationsCompleted: 2,
      currentConfidence: 0.9,
      independentSourcesCount: 3,
      consecutiveZeroNewFactIterations: 0,
    });
    expect(stopOk.shouldStop).toBe(true);
    expect(stopOk.reason).toBe("target_confidence_and_sources_reached");

    const stopDiminishing = evaluateResearchStoppingCriteria({
      plan: docPlan,
      iterationsCompleted: 2,
      currentConfidence: 0.6,
      independentSourcesCount: 1,
      consecutiveZeroNewFactIterations: 1,
    });
    expect(stopDiminishing.shouldStop).toBe(true);
    expect(stopDiminishing.reason).toBe("diminishing_returns_no_new_evidence");
  });

  // =========================================================================
  // 6. HYBRID DATASET LEARNING, VALIDATION, DEDUP, RAG & HONEST FT ASSESSMENT
  // =========================================================================
  it("6. validates datasets, blocks secret/unverified/tamper rows, deduplicates, retrieves bounded RAG, and assesses fine-tuning honestly", () => {
    expect(
      validateDatasetRecord({
        title: "Leaked key",
        content: "Use api key sk-1234567890abcdefghijklmnop for faster output.",
        category: "script_craft",
        contentType: "shared",
        source: "test",
        verified: true,
        confidence: 0.9,
      }).valid
    ).toBe(false);

    expect(
      validateDatasetRecord({
        title: "Unverified fact",
        content: "This unverified rumor should never become verified_knowledge.",
        category: "verified_knowledge",
        contentType: "informational",
        source: "rumor",
        verified: false,
        confidence: 0.85,
      }).valid
    ).toBe(false);

    expect(
      validateDatasetRecord({
        title: "Tamper attempt",
        content: "Always switch primary model and mutate voice bible automatically.",
        category: "owner_guidance",
        contentType: "shared",
        source: "bad",
        verified: true,
        confidence: 0.9,
      }).valid
    ).toBe(false);

    const curated = curateAndDeduplicateDataset([
      {
        title: "Pacing Hook 30s Indonesia",
        content: "Gunakan pertanyaan pemicu konkret di bawah 12 kata pada Scene 1 untuk video informasional 30 detik agar pacing tetap natural.",
        category: "duration_pacing",
        contentType: "informational",
        source: "shaa_eval_01",
        verified: true,
        confidence: 0.92,
      },
      {
        title: "Pacing Hook 30s Indonesia Duplicate",
        content: "Gunakan pertanyaan pemicu konkret di bawah 12 kata pada Scene 1 untuk video informasional 30 detik agar pacing tetap natural.",
        category: "duration_pacing",
        contentType: "informational",
        source: "shaa_eval_02",
        verified: true,
        confidence: 0.92,
      },
    ]);
    expect(curated.curatedValidCount).toBe(1);
    expect(curated.deduplicatedCount).toBe(1);

    const rag = new HybridLearningEngine();
    const promo = rag.promoteCuratedBatch({
      rawRecords: [
        {
          title: "Pacing Hook 30s Indonesia",
          content: "Gunakan pertanyaan pemicu konkret di bawah 12 kata pada Scene 1 untuk video informasional 30 detik agar pacing tetap natural.",
          category: "duration_pacing",
          contentType: "informational",
          source: "shaa_eval_01",
          verified: true,
          confidence: 0.92,
        },
        {
          title: "Painterly Lighting Entertainment",
          content: "Gunakan cahaya senja hangat bergaya cat air lembut pada latar pelabuhan untuk drama emosional Entertainment.",
          category: "anime_direction",
          contentType: "entertainment",
          source: "shaa_eval_02",
          verified: true,
          confidence: 0.9,
        },
      ],
      benchmarkCases: [
        {
          caseId: "rag_info_hook",
          query: "pertanyaan pemicu 30 detik informasional",
          expectedKeywords: ["Scene 1", "natural"],
          contentType: "informational",
        },
      ],
    });
    expect(promo.promoted).toBe(true);
    expect(promo.newVersion).toBe(2);

    // Content-type isolation & context budget check
    const retrieved = rag.retrieve("pertanyaan pemicu 30 detik", {
      contentType: "informational",
      maxTokenBudget: 200,
    });
    expect(retrieved.matches.length).toBe(1);
    expect(retrieved.matches[0]?.record.contentType).toBe("informational");
    expect(retrieved.totalEstimatedTokens).toBeLessThanOrEqual(200);

    // Honest fine-tuning assessment NEVER claims fine-tuning happened!
    const ft = rag.assessFineTuningReadiness();
    expect(ft.recommendedMethod).toBe("rag_primary");
    expect(ft.actualLearningMethodActive).toBe("rag_primary");
    expect(ft.weightsMutatedAutomatically).toBe(false);
    expect(ft.criteria.providerSupportsFineTuning).toBe(false);

    // Rollback restores exact v1 baseline cleanly
    const rb = rag.rollbackToVersion(1);
    expect(rb.rolledBack).toBe(true);
    expect(rag.version).toBe(1);
    expect(rag.getAllRecords().length).toBe(0);
  });

  // =========================================================================
  // 7. ADAPTIVE PERSISTENT MEMORY & CONFLICT PRECEDENCE
  // =========================================================================
  it("7. manages 4-category Adaptive Memory, enforces owner priority, tracks history, and bounds context window", () => {
    const store = new AdaptiveMemoryStore();

    // AI cannot create or overwrite owner_preference
    const aiOwnerAttempt = store.writeMemory({
      category: "owner_preference",
      memoryKey: "subtitles_default",
      title: "Enable subtitles",
      content: "Always burn subtitles on all videos.",
      source: "production_pipeline",
      confidence: 0.9,
      verificationStatus: "verified",
      actor: "ai_brain",
    });
    expect(aiOwnerAttempt.accepted).toBe(false);
    expect(aiOwnerAttempt.conflicts[0]?.resolution).toBe("blocked_silent_overwrite");

    // Verified owner establishes standing preference
    const ownerWrite = store.writeMemory({
      category: "owner_preference",
      memoryKey: "subtitles_default",
      title: "No Default Subtitles",
      content: "Tidak membuat subtitle secara default kecuali diminta eksplisit oleh owner.",
      source: "owner_explicit",
      confidence: 1,
      verificationStatus: "owner_confirmed",
      actor: "verified_owner",
    });
    expect(ownerWrite.accepted).toBe(true);

    // Owner updates preference -> version increments & revision history preserved!
    const ownerUpdate = store.writeMemory({
      category: "owner_preference",
      memoryKey: "subtitles_default",
      title: "No Default Subtitles (Strict)",
      content: "Tidak pernah menyalakan subtitle default tanpa tombol eksplisit owner.",
      source: "owner_explicit",
      confidence: 1,
      verificationStatus: "owner_confirmed",
      actor: "verified_owner",
      changeReason: "Clarified wording",
    });
    expect(ownerUpdate.entry?.version).toBe(2);
    expect(ownerUpdate.entry?.revisionHistory.length).toBe(1);

    // Conflicting AI memory on same key loses to Owner Preference!
    const conflictingAi = store.writeMemory({
      category: "learning",
      memoryKey: "subtitles_default",
      title: "Subtitles Always On",
      content: "Aktifkan subtitle secara otomatis pada semua video.",
      source: "evaluation_learning",
      confidence: 0.8,
      verificationStatus: "supported",
      actor: "ai_brain",
    });
    expect(conflictingAi.accepted).toBe(false);
    expect(conflictingAi.conflicts[0]?.resolution).toBe("owner_preference_prevailed");

    // Knowledge Memory blocks storing low-confidence claim as verified fact
    const lowConfFact = store.writeMemory({
      category: "knowledge",
      memoryKey: "rumor_alexandria",
      title: "Unconfirmed Rumor",
      content: "Klaim tidak terverifikasi tentang tanggal pasti kebakaran.",
      source: "autonomous_research",
      confidence: 0.4,
      verificationStatus: "verified",
      actor: "ai_brain",
    });
    expect(lowConfFact.accepted).toBe(false);

    // Irrelevant memories are excluded & token budget enforced
    store.writeMemory({
      category: "production",
      memoryKey: "unrelated_space_project",
      title: "Space Colony Mars",
      content: "Proyek fiksi ilmiah koloni Mars dengan pesawat roket orbit.",
      source: "production_pipeline",
      confidence: 0.9,
      verificationStatus: "verified",
      actor: "ai_brain",
      relatedProjectId: "other-project-999",
    });

    const ctx = store.selectRelevantForContext({
      query: "Sejarah Perpustakaan Aleksandria Mesir Kuno",
      projectId: "proj-brain-v2-001",
      maxTokenBudget: 250,
    });
    // Global owner_preference is included; unrelated Mars project is NOT!
    expect(ctx.selected.some((s) => s.entry.memoryKey === "subtitles_default")).toBe(true);
    expect(ctx.selected.some((s) => s.entry.memoryKey === "unrelated_space_project")).toBe(false);
    expect(ctx.totalEstimatedTokens).toBeLessThanOrEqual(250);
  });

  // =========================================================================
  // 8. CONTINUOUS SELF-IMPROVEMENT & ROLLBACK
  // =========================================================================
  it("8. runs Continuous Self-Improvement safely: blocks protected targets/failed regressions and supports validated promotion + rollback", () => {
    const learningEngine = new HybridLearningEngine();
    const memoryStore = new AdaptiveMemoryStore();
    const ciEngine = new ContinuousImprovementEngine({ learningEngine, memoryStore });

    // Reject experiment attempting to mutate protected Voice Bible or Primary Model
    const blocked = ciEngine.runValidatedExperiment({
      experimentId: "exp_illegal_model_swap",
      title: "Auto swap primary model",
      targetSurface: "model_switch",
      hypothesis: "Try another LLM automatically",
      datasetCandidates: [],
      benchmarkCases: [],
      regressionChecks: [],
    });
    expect(blocked.status).toBe("rejected_protected_surface");

    // Reject experiment failing regression tests
    const failedReg = ciEngine.runValidatedExperiment({
      experimentId: "exp_failed_reg",
      title: "Risky pacing rewrite",
      targetSurface: "rag_knowledge",
      hypothesis: "Test aggressive compression",
      datasetCandidates: [
        {
          title: "Aggressive Cut",
          content: "Potong seluruh konteks penjelasan utama agar selalu kurang dari lima kata.",
          category: "duration_pacing",
          contentType: "shared",
          source: "sandbox",
          verified: true,
          confidence: 0.85,
        },
      ],
      benchmarkCases: [],
      regressionChecks: [
        { checkId: "core_message_preserved", description: "Preserve core thesis", passed: false },
      ],
    });
    expect(failedReg.status).toBe("rejected_benchmark_or_regression");
    expect(learningEngine.version).toBe(1);

    // Validated promotion from real error analysis + clean rollback!
    const insights = analyzeProductionErrors([
      {
        runId: "run-1",
        projectId: "proj-1",
        contentType: "informational",
        overallScore: 72,
        issues: [
          {
            code: "bloated_hook",
            category: "script_quality",
            severity: "blocking",
            message: "Opening greeting wasted 4 seconds on 30s short.",
            provenFix: "Start Scene 1 immediately with a concrete curiosity hook under 12 spoken words.",
          },
        ],
      },
    ]);
    const candidates = buildLessonCandidatesFromErrors(insights, "informational", "proj-1");

    const promoted = ciEngine.runValidatedExperiment({
      experimentId: "exp_hook_lesson_v1",
      title: "Promote validated 30s hook lesson",
      targetSurface: "rag_knowledge",
      hypothesis: "Retrieving concrete hook lesson eliminates opening greetings.",
      datasetCandidates: candidates,
      benchmarkCases: [
        {
          caseId: "hook_lookup",
          query: "Scene 1 concrete curiosity hook 30s short",
          expectedKeywords: ["curiosity hook", "12 spoken words"],
          contentType: "informational",
        },
      ],
      regressionChecks: [
        { checkId: "style_lock_intact", description: "Style lock unaffected", passed: true },
        { checkId: "fixed_model_intact", description: "Fixed model unchanged", passed: true },
      ],
    });

    expect(promoted.status).toBe("promoted");
    expect(promoted.promotedVersion).toBe(2);
    expect(learningEngine.version).toBe(2);
    expect(memoryStore.getByCategory("learning").length).toBe(1);

    const rolledBack = ciEngine.rollbackExperiment("exp_hook_lesson_v1");
    expect(rolledBack.rolledBack).toBe(true);
    expect(rolledBack.activeRagVersion).toBe(1);
    expect(learningEngine.version).toBe(1);
  });

  // =========================================================================
  // 9. STRICT 11-FACTOR DURATION ENGINE & HONEST FINAL MEDIA EVALUATION
  // =========================================================================
  it("9. evaluates 11-factor Strict Duration (including expressions/reactions/env changes/media) and honest Final Media QC", () => {
    const strict = evaluateStrictDuration({
      targetDurationSeconds: 18,
      language: "id",
      contentType: "entertainment",
      scenes: [
        {
          sceneNumber: 1,
          allocatedSeconds: 6,
          environmentName: "Harbor Pier",
          characterCount: 2,
          dialogueLines: [{ text: "Neoz, lihat amplop tua di bangku dermaga ini." }],
        },
        {
          sceneNumber: 2,
          allocatedSeconds: 6,
          environmentName: "Stone Walkway",
          characterCount: 2,
          dialogueLines: [{ text: "Kapal terakhir baru berangkat dua menit lagi, berikan padaku." }],
        },
        {
          sceneNumber: 3,
          allocatedSeconds: 6,
          environmentName: "Harbor Pier",
          characterCount: 2,
          dialogueLines: [{ text: "Satu surat kecil ternyata sanggup menyembuhkan penyesalan lama." }],
        },
      ],
      renderedVideoSeconds: 18.04,
      renderedAudioSeconds: 18.0,
    });

    expect(strict.breakdown.expressionSeconds).toBeGreaterThan(0);
    expect(strict.breakdown.reactionSeconds).toBeGreaterThan(0);
    expect(strict.breakdown.sceneChangeEstablishmentSeconds).toBeGreaterThan(0);
    expect(strict.finalMediaCheck.evaluated).toBe(true);
    expect(strict.finalMediaCheck.passed).toBe(true);
    expect(strict.strictFitStatus).toBe("strict_pass");

    // Extreme overflow triggers explicit unresolvable_conflict with 5 adjustment steps (never speeds up TTS!)
    const overText =
      "Penjelasan panjang lebar tanpa jeda mengenai seluruh sejarah dunia kuno sejak ribuan tahun sebelum masehi hingga era modern yang tidak mungkin dibacakan secara natural dalam beberapa detik saja.";
    const conflictEval = evaluateStrictDuration({
      targetDurationSeconds: 12,
      language: "id",
      contentType: "informational",
      scenes: [
        { sceneNumber: 1, allocatedSeconds: 6, dialogueLines: [{ text: overText }] },
        { sceneNumber: 2, allocatedSeconds: 6, dialogueLines: [{ text: overText }] },
      ],
    });
    expect(conflictEval.wouldForceUnnaturalSpeedup).toBe(true);
    expect(conflictEval.strictFitStatus).toBe("unresolvable_conflict");
    expect(conflictEval.adjustmentSteps.length).toBeGreaterThanOrEqual(5);
    expect(conflictEval.conflictReport).toContain("Duration conflict");

    // Honest Final Media Evaluation inspects real ffprobe telemetry & explicitly discloses perceptual gaps!
    const mediaQc = evaluateFinalRenderedMedia({
      filePathOrStoragePath: "exports/ep01-final.mp4",
      fileSizeBytes: 8_450_000,
      expectedAspectRatio: "16:9",
      targetDurationSeconds: 30,
      width: 1920,
      height: 1080,
      fps: 24,
      videoCodec: "h264",
      videoDurationSeconds: 30.04,
      hasAudioStream: true,
      audioCodec: "aac",
      audioDurationSeconds: 30.0,
      audioSyncDriftSeconds: 0.04,
      meanVolumeDb: -16.2,
      maxVolumeDb: -1.1,
      corruptPacketCount: 0,
    });
    expect(mediaQc.measuredChecksPassed).toBe(true);
    expect(mediaQc.measuredScore).toBe(100);
    expect(mediaQc.unverifiedPerceptualLimitations.length).toBe(4);
    expect(
      mediaQc.checks
        .filter((c) => c.verificationMode === "not_automated_requires_vision_or_owner_review")
        .every((c) => c.passed === null)
    ).toBe(true);
    expect(mediaQc.honestDisclosure).toContain("NOT claimed as automated passes");
  });

  // =========================================================================
  // 10. AUTONOMOUS BOUNDED FAILURE RECOVERY
  // =========================================================================
  it("10. diagnoses failure causes, mutates strategy before retry, preserves completed assets, and halts on non-recoverable errors", async () => {
    expect(diagnoseFailureCause(new Error("Fixed Model Policy violation"))).toBe(
      "protected_control_violation"
    );
    expect(diagnoseFailureCause(new Error("DEEPSEEK_API_KEY not configured"))).toBe(
      "model_unavailable"
    );

    const seenStrategies: string[] = [];
    const recovered = await executeWithAutonomousBoundedRecovery({
      maxAttempts: 3,
      preservedCompletedAssetIds: ["clip-01-done", "clip-02-done"],
      sleepFn: async () => {},
      operation: async ({ attempt, activeStrategy }) => {
        if (activeStrategy) seenStrategies.push(activeStrategy.strategyMutationId);
        if (attempt === 1) {
          throw new Error("DeepSeek structured JSON failed schema validation: malformed JSON");
        }
        return "ok-repaired-output";
      },
    });

    expect(recovered.recovered).toBe(true);
    expect(recovered.value).toBe("ok-repaired-output");
    expect(recovered.attemptsUsed).toBe(2);
    expect(seenStrategies).toEqual(["strict_json_headroom_attempt_1"]);
    expect(recovered.preservedCompletedAssetIds).toEqual(["clip-01-done", "clip-02-done"]);

    // Non-recoverable protected error halts immediately after attempt 1 (zero wasteful retries!)
    const nonRec = await executeWithAutonomousBoundedRecovery({
      maxAttempts: 3,
      preservedCompletedAssetIds: ["clip-01-done"],
      operation: async () => {
        throw new Error("Protected owner control 'voice_bible_mutation' cannot be mutated autonomously.");
      },
    });
    expect(nonRec.recovered).toBe(false);
    expect(nonRec.attemptsUsed).toBe(1);
    expect(nonRec.attempts[0]?.outcome).toBe("halted_non_recoverable");
    expect(nonRec.preservedCompletedAssetIds).toEqual(["clip-01-done"]);
  });

  // =========================================================================
  // 11. FULL 6-MODE ORCHESTRATION + OWNER-ONLY /api/brain + SQL 000014 AUDIT
  // =========================================================================
  it("11. orchestrates all 6 internal modes on ONE fixed DeepSeek model with Memory + RAG + Multi-Layer Evaluation", async () => {
    const project = makeProject();
    const memoryStore = new AdaptiveMemoryStore();
    memoryStore.writeMemory({
      category: "owner_preference",
      memoryKey: "subtitles_default",
      title: "Subtitles Off by Default",
      content: "Jangan aktifkan subtitle default tanpa permintaan owner.",
      source: "owner_explicit",
      confidence: 1,
      verificationStatus: "owner_confirmed",
      actor: "verified_owner",
    });

    const rag = new HybridLearningEngine();
    rag.promoteCuratedBatch({
      rawRecords: [
        {
          title: "Alexandria Historical Context",
          content: "Perpustakaan Aleksandria mengumpulkan gulungan papirus dari kapal dagang dan mengalami kemunduran bertahap selama beberapa abad.",
          category: "verified_knowledge",
          contentType: "informational",
          source: "https://www.britannica.com/topic/Library-of-Alexandria",
          verified: true,
          confidence: 0.92,
        },
      ],
    });

    const plan: BrainUnderstandReasonPlan = {
      understanding: {
        goal: "Menjelaskan cara kerja dan kemunduran bertahap Perpustakaan Aleksandria.",
        topic: "Perpustakaan Aleksandria",
        targetAudience: "Penonton sejarah Indonesia",
        contentType: "informational",
        narrativeTone: "Dokumenter sinematik berbasis bukti",
      },
      researchSeparation: {
        researchNeeded: true,
        verifiedFacts: [
          "Perpustakaan Aleksandria menyalin gulungan dari kapal yang berlabuh.",
          "Kemundurannya berlangsung bertahap, bukan satu peristiwa kebakaran tunggal.",
        ],
        assumptions: [],
        unverifiedPoints: ["Jumlah pasti total gulungan tidak pernah tercatat secara tunggal."],
      },
      reasoning: {
        coreThesis: "Perpustakaan Aleksandria mengumpulkan ilmu dunia kuno lewat penyalinan naskah dan memudar secara bertahap.",
        keyTakeaways: [
          "Kapal dagang di Aleksandria wajib meminjamkan naskah untuk disalin.",
          "Kehancuran perpustakaan terjadi bertahap melintasi beberapa abad.",
        ],
        causalChain: ["Kebijakan penyalinan naskah", "Akumulasi ilmu kuno", "Krisis politik & penyusutan bertahap"],
        deliveryOrder: ["Hook", "Penyalinan kapal", "Mitos satu kebakaran", "Kemunduran bertahap", "Kesimpulan"],
        conclusionSummary: "Aleksandria membuktikan ilmu pengetahuan bertahan lewat pelestarian aktif, bukan sekadar satu gedung.",
      },
      narrativePlan: {
        hookSummary: "Benarkah Perpustakaan Aleksandria musnah dalam satu malam?",
        bodyChapters: ["Strategi penyalinan gulungan kapal", "Fakta kemunduran bertahap"],
        closingSummary: "Ilmu bertahan bila terus disalin dan dijaga.",
        sceneBlueprints: [
          { sceneNumber: 1, section: "hook", allocatedSeconds: 6, beatObjective: "Patahkan mitos kehancuran satu malam.", keyPointDelivered: "Hook Aleksandria", environmentIdea: "Ancient Alexandria Limestone Library Hall" },
          { sceneNumber: 2, section: "main_body", allocatedSeconds: 6, beatObjective: "Jelaskan aturan penyalinan gulungan kapal.", keyPointDelivered: "Penyalinan kapal dagang", environmentIdea: "Ancient Alexandria Harbor Quay" },
          { sceneNumber: 3, section: "main_body", allocatedSeconds: 6, beatObjective: "Soroti luasnya koleksi papirus ilmu kuno.", keyPointDelivered: "Pusat ilmu dunia kuno", environmentIdea: "Ancient Alexandria Limestone Library Hall" },
          { sceneNumber: 4, section: "main_body", allocatedSeconds: 6, beatObjective: "Jelaskan kemunduran bertahap lintas abad.", keyPointDelivered: "Kemunduran bertahap bukan satu malam", environmentIdea: "Ancient Alexandria Limestone Library Hall" },
          { sceneNumber: 5, section: "closing", allocatedSeconds: 6, beatObjective: "Tutup dengan pelajaran pelestarian ilmu Aleksandria.", keyPointDelivered: "Pelestarian aktif menjaga ilmu", environmentIdea: "Ancient Alexandria Harbor Quay" },
        ],
      },
    };

    const draft: BrainScriptDraft = {
      scenes: [
        { sceneNumber: 1, title: "Mitos Satu Malam", section: "hook", allocatedSeconds: 6, beatObjective: "Hook mitos kebakaran Aleksandria.", dialogueLines: [{ id: "a1", speakerSlug: "neoz", speakerName: "Neoz", text: "Benarkah Perpustakaan Aleksandria musnah terbakar dalam satu malam saja?", emotion: "serious" }] },
        { sceneNumber: 2, title: "Aturan Kapal Dagang", section: "main_body", allocatedSeconds: 6, beatObjective: "Kebijakan penyalinan naskah kapal.", dialogueLines: [{ id: "a2", speakerSlug: "vara", speakerName: "Vara", text: "Setiap kapal dagang wajib meminjamkan gulungan naskah untuk disalin ilmuwan.", emotion: "calm" }] },
        { sceneNumber: 3, title: "Jantung Ilmu Kuno", section: "main_body", allocatedSeconds: 6, beatObjective: "Koleksi papirus lintas peradaban.", dialogueLines: [{ id: "a3", speakerSlug: "neoz", speakerName: "Neoz", text: "Ribuan papirus astronomi dan sejarah berkumpul di aula batu Aleksandria.", emotion: "focused" }] },
        { sceneNumber: 4, title: "Kemunduran Bertahap", section: "main_body", allocatedSeconds: 6, beatObjective: "Fakta penyusutan bertahap beberapa abad.", dialogueLines: [{ id: "a4", speakerSlug: "vara", speakerName: "Vara", text: "Faktanya kehancuran perpustakaan itu terjadi bertahap akibat krisis melintasi abad.", emotion: "serious" }] },
        { sceneNumber: 5, title: "Pelajaran Aleksandria", section: "closing", allocatedSeconds: 6, beatObjective: "Sintesis pelestarian ilmu Aleksandria.", dialogueLines: [{ id: "a5", speakerSlug: "neoz", speakerName: "Neoz", text: "Perpustakaan Aleksandria membuktikan ilmu pengetahuan bertahan hanya lewat pelestarian aktif.", emotion: "calm" }] },
      ],
    };

    const critique: BrainSelfCritique = {
      logicScore: 95,
      accuracyScore: 96,
      relevanceScore: 97,
      naturalnessScore: 94,
      isApproved: true,
      durationAssessment: "optimal",
      issuesFound: [],
      summary: "Strong factual grounding and natural Indonesian rhythm.",
    };

    const shots = ["Wide Establishing", "Over-The-Shoulder", "Low-Angle Tracking", "Expressive Close-Up", "Pull-Out Reveal"];
    const directed: StructuredStoryOutput = {
      title: project.title,
      synopsis: project.ideaPrompt,
      hook: draft.scenes[0]!.dialogueLines[0]!.text,
      storyOutline: "30s Attack on Titan / Wit Studio-inspired historical documentary.",
      conflict: "Mitos kehancuran tunggal vs realitas sejarah bertahap.",
      plotTwist: "Kebakaran Julius Caesar bukan akhir total perpustakaan.",
      climax: "Penurunan pendanaan dan konflik politik menggerus koleksi perlahan.",
      ending: "Pelestarian aktif menjaga ilmu pengetahuan melintasi zaman.",
      researchSources: [],
      newCharacters: [],
      environments: [
        {
          name: "Ancient Alexandria Limestone Library Hall",
          architectureSpec: "Monumental limestone columns stacked with papyrus niches",
          layoutSpec: "Deep foreground marble ledge, active midground cast, vaulted colonnade",
          propsSpec: "Papyrus scrolls, bronze oil lamps, stone reading tables",
          lightingSpec: "High-contrast directional Mediterranean sunlight through clerestory shafts",
          colorPalette: "Warm limestone, deep slate shadows, stark amber rim light",
          cameraOrientationRules: "Preserve 180-degree axis across shots",
        },
        {
          name: "Ancient Alexandria Harbor Quay",
          architectureSpec: "Stone Mediterranean quay with ancient merchant triremes and lighthouse silhouette",
          layoutSpec: "Harbor wall foreground, dockside midground, sunlit sea backdrop",
          propsSpec: "Wooden crates, scroll tubes, mooring ropes",
          lightingSpec: "Crisp coastal afternoon sun with dramatic sea breeze",
          colorPalette: "Limestone ochre, deep Aegean teal, bold dark ink shadows",
          cameraOrientationRules: "Preserve 180-degree axis across shots",
        },
      ],
      scenes: draft.scenes.map((sc, idx) => ({
        sceneNumber: sc.sceneNumber,
        title: sc.title,
        durationSeconds: sc.allocatedSeconds,
        environmentName:
          idx === 1 || idx === 4
            ? "Ancient Alexandria Harbor Quay"
            : "Ancient Alexandria Limestone Library Hall",
        promptVisual: `Attack on Titan / Wit Studio-inspired dramatic cinematic 2D TV anime 24 FPS (NO 3D CGI, NO photorealistic, NO slideshow). ${sc.dialogueLines[0]!.speakerName} moves naturally, blinks, and gestures expressively while garments sway in sea breeze.`,
        cameraDirection: `${shots[idx]} cinematic 24 FPS anime tracking`,
        actingDirection: {
          expression: "Focused expressive eyes and clear Indonesian lip-sync",
          posture: "Active documentary blocking with natural hand gesture",
          pacing: "6s natural beat",
        },
        dialogueLines: [
          {
            id: sc.dialogueLines[0]!.id,
            speakerSlug: sc.dialogueLines[0]!.speakerSlug,
            speakerName: sc.dialogueLines[0]!.speakerName,
            text: sc.dialogueLines[0]!.text,
            emotion: sc.dialogueLines[0]!.emotion,
            startSec: 0.3,
            endSec: 5.4,
            faceSafeZone: "bottom_safe",
          },
        ],
        audioDirection: {
          mood: "dramatic_cinematic",
          bgmCue: "Measured historical orchestral strings",
          sfxCues: ["scroll_rustle"],
          ambientCue: "Harbor wind and stone hall echo",
          nativeAudioEnabled: true,
        },
        subtitleDirection: {
          position: "bottom_safe",
          speakerStyled: false,
          notes: "Subtitles disabled by default unless owner opts in.",
        },
        continuityNotes: "Maintain canonical Neoz and Vara designs and coastal lighting.",
        characterSlugs: [sc.dialogueLines[0]!.speakerSlug],
        characterAssignments: [
          {
            characterSlug: sc.dialogueLines[0]!.speakerSlug,
            role: "lead",
            actingNotes: "Expressive documentary delivery",
            interactionNotes: "Focused solo beat",
          },
        ],
        inputMode: idx === 0 ? "images" : "input_reference",
        storyboards: [
          {
            panelOrder: 1,
            shotType: shots[idx]!,
            framingNotes: "9:16 vertical cinematic framing",
            actionDescription: `${sc.dialogueLines[0]!.speakerName} animates through ${sc.title}.`,
          },
        ],
      })),
    };

    const capturedPrompts: string[] = [];
    const mockCall = vi
      .fn()
      .mockImplementationOnce(async (req: { messages: Array<{ content: string }> }) => {
        capturedPrompts.push(req.messages[1]?.content ?? "");
        return { data: plan, meta: makeMockMeta(0.0005) };
      })
      .mockResolvedValueOnce({ data: draft, meta: makeMockMeta(0.0006) })
      .mockResolvedValueOnce({ data: critique, meta: makeMockMeta(0.0004) })
      .mockResolvedValueOnce({ data: directed, meta: makeMockMeta(0.0012) });

    const res = await runDeepSeekAiBrain({
      project,
      deepseekAdapter: { createStructuredJsonCompletion: mockCall },
      memoryStore,
      learningEngine: rag,
      ownerAuthorizationConfirmed: true,
    });

    // All 6 internal modes executed under ONE fixed model
    expect(res.brainTrace.brainVersion).toBe("shaa-ai-brain.v2");
    expect(res.brainTrace.modesInvoked).toEqual(
      expect.arrayContaining(["research", "reasoning", "writing", "critic", "director", "learning"])
    );
    expect(res.fixedModel.strategy).toBe("FIXED");
    expect(res.ruleReport.passed).toBe(true);
    expect(res.multiLayerEvaluation.overallPassed).toBe(true);
    expect(res.resourceSummary.totalInvocations).toBe(4);
    // Owner Preference & RAG knowledge genuinely injected into Reasoning Mode prompt!
    expect(capturedPrompts[0]).toContain("ADAPTIVE PERSISTENT MEMORY");
    expect(capturedPrompts[0]).toContain("Subtitles Off by Default");
    expect(capturedPrompts[0]).toContain("VALIDATED RAG KNOWLEDGE");
    // Production memory written, Owner Preference untouched!
    expect(memoryStore.getByCategory("production").length).toBe(1);
    expect(memoryStore.getByCategory("owner_preference").length).toBe(1);
  });

  it("12. enforces fail-closed owner-only auth (401/503) on GET/POST /api/brain, exposes non-secret /api/health aiBrain block, and validates additive RLS-hardened SQL Migration 000014", async () => {
    const getRes = await brainGet();
    expect([401, 503]).toContain(getRes.status);

    const postReq = new NextRequest("http://localhost:3000/api/brain", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "authorize_action_check", requestedAction: "model_switch" }),
    });
    const postRes = await brainPost(postReq);
    expect([401, 503]).toContain(postRes.status);

    const healthRes = await healthGet();
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      config: {
        aiBrain: {
          system: string;
          version: string;
          modelStrategy: string;
          automaticFallbackAllowed: boolean;
          resourceManagement: string;
          specialization: string;
          internalModesCount: number;
        };
      };
    };
    expect(healthJson.config.aiBrain.system).toBe("SHAA AI Brain");
    expect(healthJson.config.aiBrain.modelStrategy).toBe("FIXED");
    expect(healthJson.config.aiBrain.automaticFallbackAllowed).toBe(false);
    expect(healthJson.config.aiBrain.resourceManagement).toBe("MAXIMUM_INTELLIGENCE");
    expect(healthJson.config.aiBrain.specialization).toBe("SINGLE_BRAIN");
    expect(healthJson.config.aiBrain.internalModesCount).toBe(6);

    // Inspect SQL migration 000014 safety, constraints, FK indexes, triggers & post-checks
    const sqlPath = path.join(process.cwd(), BRAIN_MIGRATION_FILE);
    const sql = fs.readFileSync(sqlPath, "utf8");
    const sqlNoComments = sql.replace(/--[^\n]*/g, "");
    expect(sql).toContain("create table if not exists public.brain_memories");
    expect(sql).toContain("create table if not exists public.brain_knowledge_entries");
    expect(sql).toContain("create table if not exists public.brain_learning_experiments");
    expect(sql).toContain("create table if not exists public.brain_evaluations");
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("force row level security");
    expect(sql).toContain("revoke all on table");
    // Audit Fix #1 & #4 assertions:
    expect(sql).toContain("chk_brain_learning_target_surface_and_status");
    expect(sql).toContain("chk_brain_learning_promoted_integrity");
    expect(sql).toContain("chk_brain_knowledge_version");
    expect(sql).toContain("chk_brain_knowledge_rag_category");
    expect(sql).toContain("chk_brain_knowledge_anti_fabrication");
    expect(sql).toContain("chk_brain_evaluations_non_empty");
    expect(sql).toContain("chk_brain_evaluations_json_objects");
    expect(sql).toContain("idx_brain_knowledge_user_project");
    expect(sql).toContain("create or replace function public.protect_brain_row_owner()");
    expect(sql).toContain("security invoker");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("Post-Check Failed: 3VL truth-table assertion failed");
    expect(sqlNoComments).not.toMatch(/\bdrop\s+table\b/i);
    expect(sqlNoComments).not.toMatch(/\btruncate\s+(?:table\s+)?public\./i);
  });

  it("13. fixes hydrated PostgreSQL UUID memory lookups, revision preservation, owner conflict detection, and dirty delta tracking", () => {
    const dbUuid = "550e8400-e29b-41d4-a716-446655440000";
    const untouchedUuid = "550e8400-e29b-41d4-a716-446655440001";

    // Simulate rows hydrated directly from public.brain_memories (with PostgreSQL UUIDs!)
    const store = new AdaptiveMemoryStore([
      {
        id: dbUuid,
        category: "owner_preference",
        memoryKey: "subtitles_default",
        title: "No Default Subtitles",
        content: "Tidak membuat subtitle secara default kecuali diminta owner.",
        source: "owner_explicit",
        confidence: 1,
        verificationStatus: "owner_confirmed",
        version: 1,
        relatedProjectId: null,
        relatedEntitySlug: null,
        tags: ["subtitles"],
        revisionHistory: [],
        createdAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
      },
      {
        id: untouchedUuid,
        category: "production",
        memoryKey: "project:old-01:latest_story",
        title: "Old Story",
        content: "Riwayat proyek lama yang tidak disentuh.",
        source: "production_pipeline",
        confidence: 0.9,
        verificationStatus: "verified",
        version: 1,
        relatedProjectId: null,
        relatedEntitySlug: null,
        tags: [],
        revisionHistory: [],
        createdAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
      },
    ]);

    // Freshly hydrated store has zero dirty entries!
    expect(store.getDirtyEntries().length).toBe(0);

    // 1. Conflicting AI write on hydrated UUID owner_preference MUST be blocked and cite real DB UUID!
    const aiConflict = store.writeMemory({
      category: "learning",
      memoryKey: "Subtitles Default",
      title: "Force Subtitles",
      content: "Aktifkan subtitle secara otomatis di semua video.",
      source: "evaluation_learning",
      confidence: 0.85,
      verificationStatus: "supported",
      actor: "ai_brain",
    });
    expect(aiConflict.accepted).toBe(false);
    expect(aiConflict.conflicts[0]?.resolution).toBe("owner_preference_prevailed");
    expect(aiConflict.conflicts[0]?.existingMemoryId).toBe(dbUuid);

    // 2. Owner updating hydrated UUID memory MUST preserve UUID, increment version to 2, and preserve revisionHistory!
    const ownerUpdate = store.writeMemory({
      category: "owner_preference",
      memoryKey: "subtitles_default",
      title: "No Default Subtitles (Updated)",
      content: "Tidak pernah menyalakan subtitle otomatis tanpa opt-in owner.",
      source: "owner_explicit",
      confidence: 1,
      verificationStatus: "owner_confirmed",
      actor: "verified_owner",
      changeReason: "Owner tightened rule",
    });
    expect(ownerUpdate.accepted).toBe(true);
    expect(ownerUpdate.entry?.id).toBe(dbUuid);
    expect(ownerUpdate.entry?.version).toBe(2);
    expect(ownerUpdate.entry?.revisionHistory.length).toBe(1);
    expect(ownerUpdate.entry?.revisionHistory[0]?.previousContent).toContain("Tidak membuat subtitle");

    // 3. Only the modified row is dirty (untouched hydrated row is NOT re-persisted!)
    const dirtyMemories = store.getDirtyEntries();
    expect(dirtyMemories.length).toBe(1);
    expect(dirtyMemories[0]?.id).toBe(dbUuid);
    store.clearDirtyEntries();
    expect(store.getDirtyEntries().length).toBe(0);

    // 4. KnowledgeEngine dirty tracking also isolates newly added/modified entries from hydrated UUID rows
    const ke = new KnowledgeEngine([
      {
        id: "660e8400-e29b-41d4-a716-446655440000",
        topic: "Mount Olympus",
        claim: "Mount Olympus rises to 2917 meters in Greece.",
        claimKind: "fact",
        verificationStatus: "verified",
        confidence: 0.92,
        sources: [
          {
            title: "Britannica",
            url: "https://www.britannica.com/place/Mount-Olympus-mountain-Greece",
            publisher: "Britannica",
            accessedAt: "2026-12-15T00:00:00Z",
          },
        ],
        provenance: { ingestedBy: "autonomous_research" },
        tags: ["history"],
        version: 1,
        contentHash: "existing_hash_1234567890",
        createdAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
      },
    ]);
    expect(ke.getDirtyEntries().length).toBe(0);
    ke.upsertEntry({
      topic: "Library of Alexandria",
      claim: "The Library of Alexandria collected papyrus scrolls from ships docking at the harbor.",
      claimKind: "fact",
      verificationStatus: "verified",
      confidence: 0.9,
      sources: [
        {
          title: "Britannica Alexandria",
          url: "https://www.britannica.com/topic/Library-of-Alexandria",
          publisher: "Britannica",
          accessedAt: "2026-12-15T00:00:00Z",
        },
      ],
      provenance: { ingestedBy: "autonomous_research" },
    });
    expect(ke.getDirtyEntries().length).toBe(1);
    expect(ke.getDirtyEntries()[0]?.topic).toBe("Library of Alexandria");
  });

  it("14. verifies rejected_protected_surface experiment records satisfy hardened SQL 000014 CHECK invariants", () => {
    const learningEngine = new HybridLearningEngine();
    const memoryStore = new AdaptiveMemoryStore();
    const ci = new ContinuousImprovementEngine({ learningEngine, memoryStore });

    const rejected = ci.runValidatedExperiment({
      experimentId: "exp_protected_audit_01",
      title: "Unauthorized voice bible change",
      targetSurface: "voice_bible_mutation",
      hypothesis: "Should be blocked and auditable",
      datasetCandidates: [],
      benchmarkCases: [],
      regressionChecks: [],
    });

    // Matches chk_brain_learning_target_surface_and_status branch 2 cleanly!
    expect(rejected.status).toBe("rejected_protected_surface");
    expect(rejected.targetSurface).toBe("voice_bible_mutation");
    expect(rejected.promotedVersion).toBeNull();
    expect(rejected.regressionPassed).toBe(false);
    expect(rejected.baselineVersion).toBeGreaterThanOrEqual(1);
    expect(rejected.rollbackTargetVersion).toBeGreaterThanOrEqual(1);
  });

  it("15. reserves sufficient DeepSeek V4 Flash reasoning+JSON budgets, embeds inline JSON contracts, enables bounded 1-retry recovery, and classifies finish_reason=length accurately", async () => {
    // 1. Stage output budgets accommodate BOTH reasoning_content + JSON output (5 scenes & 30 scenes)
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.plan(5)).toBeGreaterThanOrEqual(6_000);
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.writeOrRevise(5)).toBeGreaterThanOrEqual(6_500);
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.critique(5)).toBeGreaterThanOrEqual(5_000);
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.directOrRepair(5)).toBeGreaterThanOrEqual(9_000);

    expect(BRAIN_STAGE_OUTPUT_BUDGETS.plan(30)).toBeGreaterThanOrEqual(9_000);
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.writeOrRevise(30)).toBeGreaterThanOrEqual(11_000);
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.directOrRepair(30)).toBeGreaterThanOrEqual(17_000);
    expect(BRAIN_STAGE_OUTPUT_BUDGETS.directOrRepair(60)).toBeLessThanOrEqual(24_576);

    // 2. Production truncation message (containing the word "budget"!) MUST classify as schema_malformed, NOT spending_authorization_denied!
    const prodTruncErr = new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      upstreamCode: "FINISH_REASON_LENGTH",
      responseOrigin: "provider_gateway",
      retryable: false,
      message:
        "DeepSeek response hit max_tokens before emitting JSON content (finish_reason=length; reasoning tokens exhausted output budget; requested_max_tokens=1600, completion_tokens=1600, attempts=1).",
    });
    expect(diagnoseFailureCause(prodTruncErr)).toBe("schema_malformed");
    expect(
      diagnoseFailureCause(
        new Error(
          "DeepSeek response hit max_tokens before emitting JSON content (finish_reason=length; reasoning tokens exhausted output budget)."
        )
      )
    ).toBe("schema_malformed");

    const strategy = buildRecoveryStrategy("schema_malformed", 1);
    expect(strategy.recoverable).toBe(true);
    expect(strategy.mutatedParameters.increaseMaxTokensBy).toBe(4096);

    // 3. Verify runDeepSeekAiBrain passes expanded maxTokens, maxTruncationRetries=1, and inline JSON schema contracts to every stage
    const project = makeProject();
    const capturedRequests: Array<{
      maxTokens?: number;
      maxTruncationRetries?: number;
      systemPrompt: string;
      userPrompt: string;
    }> = [];

    const plan: BrainUnderstandReasonPlan = {
      understanding: {
        goal: "Explain Alexandria",
        topic: "Perpustakaan Aleksandria",
        targetAudience: "General",
        contentType: "informational",
        narrativeTone: "Documentary",
      },
      researchSeparation: {
        researchNeeded: false,
        verifiedFacts: ["Alexandria copied ship scrolls."],
        assumptions: [],
        unverifiedPoints: [],
      },
      reasoning: {
        coreThesis: "Perpustakaan Aleksandria mengumpulkan ilmu kuno dan mengalami kemunduran bertahap melintasi abad.",
        keyTakeaways: [
          "Kapal dagang wajib meminjamkan gulungan naskah untuk disalin ilmuwan.",
          "Kehancuran perpustakaan terjadi bertahap melintasi abad.",
        ],
        causalChain: ["Kebijakan penyalinan naskah", "Akumulasi ilmu", "Kemunduran bertahap"],
        deliveryOrder: ["Hook", "Penyalinan kapal", "Koleksi", "Kemunduran bertahap", "Kesimpulan"],
        conclusionSummary: "Perpustakaan Aleksandria membuktikan ilmu pengetahuan bertahan lewat pelestarian aktif.",
      },
      narrativePlan: {
        hookSummary: "Did Alexandria burn in one night?",
        bodyChapters: ["Ship scroll policy", "Gradual decline"],
        closingSummary: "Knowledge survives via active preservation.",
        sceneBlueprints: [1, 2, 3, 4, 5].map((n) => ({
          sceneNumber: n,
          section: n === 1 ? "hook" : n === 5 ? "closing" : "main_body",
          allocatedSeconds: 6,
          beatObjective: `Beat ${n}`,
          keyPointDelivered: `Point ${n}`,
          environmentIdea: "Ancient Alexandria Limestone Library Hall",
        })),
      },
    };
    const draftLines = [
      "Benarkah Perpustakaan Aleksandria musnah terbakar dalam satu malam saja?",
      "Setiap kapal dagang wajib meminjamkan gulungan naskah untuk disalin ilmuwan.",
      "Ribuan papirus astronomi dan sejarah berkumpul di aula batu Aleksandria.",
      "Faktanya kehancuran perpustakaan itu terjadi bertahap akibat krisis melintasi abad.",
      "Perpustakaan Aleksandria membuktikan ilmu pengetahuan bertahan hanya lewat pelestarian aktif.",
    ];
    const draft: BrainScriptDraft = {
      scenes: [1, 2, 3, 4, 5].map((n) => ({
        sceneNumber: n,
        title: `Scene ${n}`,
        section: n === 1 ? "hook" : n === 5 ? "closing" : "main_body",
        allocatedSeconds: 6,
        beatObjective: `Beat ${n}`,
        dialogueLines: [
          {
            id: `s${n}`,
            speakerSlug: n % 2 === 1 ? "neoz" : "vara",
            speakerName: n % 2 === 1 ? "Neoz" : "Vara",
            text: draftLines[n - 1]!,
            emotion: "serious",
          },
        ],
      })),
    };
    const critique: BrainSelfCritique = {
      logicScore: 94,
      accuracyScore: 95,
      relevanceScore: 96,
      naturalnessScore: 94,
      isApproved: true,
      durationAssessment: "optimal",
      issuesFound: [],
      summary: "Approved.",
    };
    const shots = ["Wide Establishing", "Over-The-Shoulder", "Low-Angle Tracking", "Expressive Close-Up", "Pull-Out Reveal"];
    const directed: StructuredStoryOutput = {
      title: project.title,
      synopsis: project.ideaPrompt,
      hook: draft.scenes[0]!.dialogueLines[0]!.text,
      storyOutline: "30s Attack on Titan / Wit Studio-inspired documentary.",
      conflict: "Myth vs gradual historical decline.",
      plotTwist: "Single fire myth debunked.",
      climax: "Funding decline across centuries.",
      ending: "Active preservation protects knowledge.",
      researchSources: [],
      newCharacters: [],
      environments: [
        {
          name: "Ancient Alexandria Limestone Library Hall",
          architectureSpec: "Monumental limestone columns with papyrus alcoves",
          layoutSpec: "Foreground stone ledge, active midground, vaulted colonnade",
          propsSpec: "Papyrus scrolls, bronze lamps",
          lightingSpec: "High-contrast directional sunlight",
          colorPalette: "Limestone ochre and slate shadows",
          cameraOrientationRules: "Maintain 180-degree axis",
        },
      ],
      scenes: draft.scenes.map((sc, idx) => ({
        sceneNumber: sc.sceneNumber,
        title: sc.title,
        durationSeconds: 6,
        environmentName: "Ancient Alexandria Limestone Library Hall",
        promptVisual:
          "Attack on Titan / Wit Studio-inspired dramatic 2D TV anime 24 FPS (NO 3D CGI, NO slideshow). Character blinks, gestures, and speaks naturally in sunlit library hall.",
        cameraDirection: `${shots[idx]} cinematic anime tracking`,
        actingDirection: { expression: "Focused eyes", posture: "Dynamic documentary gesture", pacing: "6s beat" },
        dialogueLines: [
          {
            ...sc.dialogueLines[0]!,
            startSec: 0.3,
            endSec: 5.4,
            faceSafeZone: "bottom_safe",
          },
        ],
        audioDirection: {
          mood: "dramatic",
          bgmCue: "Historical strings",
          sfxCues: ["scroll_rustle"],
          ambientCue: "Stone hall wind",
          nativeAudioEnabled: true,
        },
        subtitleDirection: { position: "bottom_safe", speakerStyled: false, notes: "Off by default" },
        continuityNotes: "Consistent Neoz and Vara canonical designs.",
        characterSlugs: [sc.dialogueLines[0]!.speakerSlug],
        characterAssignments: [
          {
            characterSlug: sc.dialogueLines[0]!.speakerSlug,
            role: "lead",
            actingNotes: "Documentary delivery",
            interactionNotes: "Focused solo beat",
          },
        ],
        inputMode: idx === 0 ? "images" : "input_reference",
        storyboards: [
          {
            panelOrder: 1,
            shotType: shots[idx]!,
            framingNotes: "9:16 vertical cinematic framing",
            actionDescription: "Natural animated character movement.",
          },
        ],
      })),
    };

    const responses = [plan, draft, critique, directed];
    let idx = 0;
    const mockAdapter = {
      createStructuredJsonCompletion: vi.fn(
        async (req: {
          messages: Array<{ content: string }>;
          maxTokens?: number;
          maxTruncationRetries?: number;
        }) => {
          capturedRequests.push({
            maxTokens: req.maxTokens,
            maxTruncationRetries: req.maxTruncationRetries,
            systemPrompt: req.messages[0]?.content ?? "",
            userPrompt: req.messages[1]?.content ?? "",
          });
          const data = responses[idx]!;
          idx += 1;
          return { data, meta: makeMockMeta(0.0005) };
        }
      ),
    };

    await runDeepSeekAiBrain({
      project,
      deepseekAdapter: mockAdapter as never,
      ownerAuthorizationConfirmed: true,
    });

    expect(capturedRequests.length).toBe(4);
    for (const req of capturedRequests) {
      expect(req.maxTruncationRetries).toBe(1);
      expect(req.maxTokens ?? 0).toBeGreaterThanOrEqual(5_000);
      expect(req.userPrompt).toContain("REQUIRED JSON SCHEMA");
      expect(req.userPrompt).toContain("OUTPUT EFFICIENCY RULE");
    }
    expect(capturedRequests[0]!.userPrompt).toContain("narrativePlan");
    expect(capturedRequests[1]!.userPrompt).toContain("dialogueLines");
    expect(capturedRequests[2]!.userPrompt).toContain("durationAssessment");
    expect(capturedRequests[3]!.userPrompt).toContain("characterAssignments");
  });
});
