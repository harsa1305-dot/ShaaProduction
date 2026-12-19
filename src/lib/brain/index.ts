export {
  BRAIN_INTERNAL_MODES,
  PROTECTED_OWNER_CONTROLS,
  SHAA_AI_BRAIN_IDENTITY,
  type AutonomousBrainActionId,
  type BrainInternalModeId,
  type BrainInternalModeSpec,
  type ProtectedOwnerControlId,
  type ShaaAiBrainIdentityManifest,
} from "./brain-identity";

export {
  assertFixedModelCompliance,
  buildOwnerModelMigrationPlan,
  createFixedModelGuardedAdapter,
  resolveFixedBrainModelIdentity,
  type FixedBrainModelIdentity,
  type ModelMigrationBenchmarkEntry,
  type OwnerModelMigrationPlan,
} from "./fixed-model-policy";

export {
  BrainResourceLedger,
  computeAnalysisFingerprint,
  DEFAULT_MAXIMUM_INTELLIGENCE_POLICY,
  type MaximumIntelligencePolicyConfig,
  type ModeResourceUsageRecord,
  type ResourceLedgerSummary,
} from "./resource-policy";

export {
  authorizeBrainAction,
  evaluateCompletedAssetProtectionRules,
  evaluatePreProductionRules,
  evaluateStoryOutputRules,
  type BrainRequestedAction,
  type DeterministicRuleCheck,
  type RuleEngineActionDecision,
  type RuleEngineReport,
} from "./rule-engine";

export {
  isValidKnowledgeSourceUrl,
  KnowledgeEngine,
  type KnowledgeClaimKind,
  type KnowledgeConflictRecord,
  type KnowledgeEntry,
  type KnowledgeIngestInput,
  type KnowledgeIngestOutcome,
  type KnowledgeProvenance,
  type KnowledgeSourceRef,
  type KnowledgeVerificationStatus,
} from "./knowledge-engine";

export {
  assessRiskAdaptiveResearchPlan,
  classifySourceCredibility,
  compareMultiSourceEvidence,
  evaluateResearchStoppingCriteria,
  executeRiskAdaptiveResearch,
  type ComparedSourceRecord,
  type MultiSourceClaimComparison,
  type ResearchDepthTier,
  type ResearchStoppingVerdict,
  type RiskAdaptiveResearchPlan,
  type SourceCredibilityTier,
} from "./risk-adaptive-research";

export {
  curateAndDeduplicateDataset,
  HybridLearningEngine,
  validateDatasetRecord,
  type CuratedDatasetRecord,
  type DatasetCurationReport,
  type DatasetValidationDecision,
  type FineTuningAssessmentReport,
  type LearningDatasetCategory,
  type RagBenchmarkCase,
  type RagBenchmarkReport,
  type RagIndexSnapshot,
  type RagRetrievalMatch,
  type RagRetrievalResult,
  type RawDatasetRecordInput,
} from "./hybrid-learning-engine";

export {
  AdaptiveMemoryStore,
  type BrainMemoryCategory,
  type BrainMemoryConflict,
  type BrainMemoryEntry,
  type BrainMemoryRevisionRecord,
  type BrainMemorySource,
  type BrainMemoryVerificationStatus,
  type ContextMemorySelection,
  type WriteMemoryInput,
  type WriteMemoryOutcome,
} from "./adaptive-memory";

export {
  analyzeProductionErrors,
  buildLessonCandidatesFromErrors,
  ContinuousImprovementEngine,
  type ErrorPatternInsight,
  type ImprovementExperimentProposal,
  type ImprovementExperimentRecord,
  type ImprovementTargetSurface,
  type ProductionEvaluationSignal,
} from "./continuous-improvement";

export {
  evaluateFinalRenderedMedia,
  runMultiLayerEvaluation,
  type EvaluationLayerScore,
  type FinalMediaCheckItem,
  type FinalMediaQualityReport,
  type MultiLayerEvaluationReport,
  type OwnerFeedbackInput,
  type RenderedMediaProbeInput,
} from "./multi-layer-evaluator";

export {
  buildStrictDurationBlueprint,
  evaluateStrictDuration,
  resolveStorytellingTempoProfile,
  type StorytellingTempoProfile,
  type StrictDurationEvaluation,
  type StrictSceneTimingBreakdown,
  type StrictSceneTimingInput,
} from "./strict-duration-engine";

export {
  buildRecoveryStrategy,
  diagnoseFailureCause,
  executeWithAutonomousBoundedRecovery,
  type BoundedRecoveryResult,
  type BrainFailureCategory,
  type RecoveryAttemptRecord,
  type RecoveryStrategyPlan,
} from "./autonomous-recovery";

export {
  BRAIN_MIGRATION_FILE,
  SupabaseBrainRepository,
  type HydratedBrainStores,
} from "./brain-repository";

export {
  PERMANENT_ANIME_STYLE_LOCK_VERSION,
  resolvePermanentAnimeStyleLock,
  resolvePermanentStyleLockForProject,
  validatePermanentAnimeStyleLock,
  enforcePermanentStyleLockOnStory,
  type LockedMascotIdentityRule,
  type PermanentAnimeStyleLock,
  type StyleLockViolationCategory,
  type StyleLockViolation,
  type StyleLockValidationReport,
} from "./permanent-style-lock";

export {
  parseDurationTextToSeconds,
  parseProductionDurationAndQuantityIntent,
  reconcileSceneDurationsToTarget,
  type CreativeScaleProfile,
  type ParseProductionIntentInput,
  type ProductionOutputIntent,
  type ProductionOutputMode,
  type ProviderClipCompatibilitySummary,
  type ReconcileSceneDurationsResult,
} from "./duration-intent-parser";

export {
  NATURAL_SPEAKING_RATES,
  countSpokenWords,
  estimateRequestedTopicScopePoints,
  buildIntelligentDurationPlan,
  estimateScriptDuration,
  type DurationLanguage,
  type NaturalSpeakingRateSpec,
  type DurationRealismStatus,
  type DurationRealismVerdict,
  type DurationSectionBudget,
  type SceneDurationSlot,
  type IntelligentDurationPlan,
  type ScriptDialogueTimingInput,
  type ScriptSceneTimingInput,
  type SceneTimingEstimate,
  type ScriptDurationEstimate,
} from "./duration-planner";

export {
  validateScriptQualityBeforeStoryboard,
  type ScriptQualityCheckId,
  type ScriptQualityCheckResult,
  type DraftedScriptSceneInput,
  type ValidateScriptQualityInput,
  type ScriptQualityValidationReport,
} from "./script-quality-validator";

export {
  ADAPTIVE_MODE_DIRECTIVES,
  resolveAdaptiveBrainStrategy,
  type AdaptiveDomainMode,
  type AdaptiveFormatMode,
  type AdaptiveThinkingMode,
  type AdaptiveModeDirective,
  type ResolvedAdaptiveBrainStrategy,
} from "./adaptive-strategy";

export {
  AI_BRAIN_STAGE_META,
  advanceDeepSeekAiBrainStage,
  BRAIN_STAGE_OUTPUT_BUDGETS,
  brainUnderstandReasonPlanSchema,
  brainScriptDraftSchema,
  brainSelfCritiqueSchema,
  createInitialAiBrainCheckpoint,
  runDeepSeekAiBrain,
  type AdvanceDeepSeekAiBrainStageResult,
  type AiBrainCheckpointStage,
  type AiBrainStageCheckpoint,
  type BrainUnderstandReasonPlan,
  type BrainScriptDraft,
  type BrainSelfCritique,
  type BrainStageName,
  type BrainStageExecutionRecord,
  type ShaaAiBrainTrace,
  type RunDeepSeekAiBrainInput,
  type RunDeepSeekAiBrainResult,
} from "./deepseek-ai-brain";

export {
  buildDeterministicSocialMediaMetadata,
  buildSocialMetadataPromptMessages,
  generateAiSocialMediaMetadata,
  normalizeSocialMediaMetadata,
  sanitizeRelevantHashtags,
  sanitizeYoutubeTags,
  SOCIAL_METADATA_JSON_CONTRACT,
  socialMediaMetadataEditSchema,
  socialMediaMetadataOutputSchema,
  type GenerateAiSocialMediaMetadataResult,
  type RawSocialMediaMetadataOutput,
  type SocialMediaMetadataContext,
  type SocialMediaMetadataEditInput,
  type SocialMediaMetadataPackage,
  type SocialMediaMetadataSceneSnippet,
  type SocialMetadataGenerationSource,
} from "./social-metadata-generator";
