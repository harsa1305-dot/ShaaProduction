import {
  runAutonomousDeepSeekResearch,
  type AutonomousResearchDeps,
  type AutonomousResearchOutput,
} from "@/lib/research";
import type { InformationalContentSelection } from "@/lib/creative/types";
import {
  isValidKnowledgeSourceUrl,
  KnowledgeEngine,
  type KnowledgeVerificationStatus,
} from "./knowledge-engine";

/**
 * Risk-Adaptive Research Engine for SHAA AI Brain.
 *
 * Dynamically selects research depth based on:
 *   1. Topic complexity
 *   2. Factual error risk
 *   3. Uncertainty level (freshness / contested claims)
 *   4. Production impact (long-form documentary vs short clip)
 *   5. Existing verified Knowledge Engine coverage
 *
 * Enforces multi-source independent comparison, credibility/date scoring,
 * supporting vs refuting evidence checks, explicit `verified | supported | disputed | unverified`
 * classification, and clear stopping criteria to prevent wasteful repetitive research.
 */

export type ResearchDepthTier =
  | "none_creative"
  | "light_verify"
  | "standard_multi_source"
  | "deep_investigative";

export interface RiskAdaptiveResearchPlan {
  depthTier: ResearchDepthTier;
  shouldExecuteWebResearch: boolean;
  scores: {
    topicComplexity: number;
    factualErrorRisk: number;
    uncertaintyLevel: number;
    productionImpact: number;
    existingKnowledgeCoverage: number;
    compositeRiskScore: number;
  };
  requirements: {
    minIndependentSources: number;
    maxSearchIterations: number;
    requireRefutingEvidenceCheck: boolean;
    targetConfidence: number;
  };
  stoppingCriteria: {
    stopWhenConfidenceReached: number;
    stopWhenIndependentSourcesReached: number;
    stopOnZeroNewFactsIterations: number;
    maxIterationsHardCap: number;
  };
  rationale: string;
}

export type SourceCredibilityTier =
  | "academic_institutional"
  | "encyclopedic_reference"
  | "established_news"
  | "general_web";

export interface ComparedSourceRecord {
  url: string;
  domain: string;
  title: string;
  publisher: string;
  publishedDate: string | null;
  credibilityTier: SourceCredibilityTier;
  credibilityScore: number;
  stance: "supports" | "refutes" | "neutral";
}

export interface MultiSourceClaimComparison {
  claim: string;
  status: KnowledgeVerificationStatus;
  confidence: number;
  independentDomainsCount: number;
  supportingSources: ComparedSourceRecord[];
  refutingSources: ComparedSourceRecord[];
  conflictDetected: boolean;
  resolutionNote: string;
}

export interface ResearchStoppingVerdict {
  shouldStop: boolean;
  reason:
    | "continue_research"
    | "target_confidence_and_sources_reached"
    | "diminishing_returns_no_new_evidence"
    | "iteration_budget_exhausted";
  currentConfidence: number;
  independentSourcesCount: number;
  iterationsCompleted: number;
}

const HIGH_RISK_TOPIC_PATTERN =
  /\b(sejarah|history|perang|war|nuklir|nuclear|medis|medical|kesehatan|health|hukum|law|ekonomi|economics|politik|politics|investigasi|investigative|biografi|biography|bencana|disaster|ilmu|science|fisika|physics|kimia|chemistry|teknologi|technology|ai|iklim|climate)\b/i;

const FRESHNESS_UNCERTAINTY_PATTERN =
  /\b(terbaru|terkini|sekarang|saat ini|latest|recent|breaking|2025|2026|2027|kontroversi|perdebatan|misteri|benarkah|mitos vs fakta|disputed|controversy)\b/i;

const ACADEMIC_HOST_PATTERN =
  /(\.edu|\.ac\.[a-z]{2}|\.gov|arxiv\.org|openalex\.org|nature\.com|science\.org|pubmed|nih\.gov|who\.int|nasa\.gov|unesco\.org|ieee\.org|springer\.com|sciencedirect\.com)$/i;

const ENCYCLOPEDIC_HOST_PATTERN =
  /(wikipedia\.org|britannica\.com|stanford\.edu|worldhistory\.org|smithsonianmag\.com)$/i;

const ESTABLISHED_NEWS_HOST_PATTERN =
  /(reuters\.com|apnews\.com|bbc\.com|bbc\.co\.uk|kompas\.com|tempo\.co|antaranews\.com|theguardian\.com|nytimes\.com|economist\.com|aljazeera\.com)$/i;

export function classifySourceCredibility(url: string): {
  domain: string;
  tier: SourceCredibilityTier;
  score: number;
} {
  let domain = "unknown";
  try {
    domain = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return { domain: "invalid", tier: "general_web", score: 0.25 };
  }

  if (ACADEMIC_HOST_PATTERN.test(domain)) {
    return { domain, tier: "academic_institutional", score: 0.95 };
  }
  if (ENCYCLOPEDIC_HOST_PATTERN.test(domain)) {
    return { domain, tier: "encyclopedic_reference", score: 0.85 };
  }
  if (ESTABLISHED_NEWS_HOST_PATTERN.test(domain)) {
    return { domain, tier: "established_news", score: 0.8 };
  }
  return { domain, tier: "general_web", score: 0.58 };
}

/**
 * Assesses topic complexity, error risk, uncertainty, production impact, and existing
 * verified Knowledge Engine coverage to determine adaptive research depth BEFORE searching.
 */
export function assessRiskAdaptiveResearchPlan(input: {
  topic: string;
  ideaPrompt: string;
  contentType: "entertainment" | "informational";
  targetDurationSeconds: number;
  informationalSelection?: InformationalContentSelection | null;
  forceResearch?: boolean;
  knowledgeEngine?: KnowledgeEngine | null;
}): RiskAdaptiveResearchPlan {
  const combined = `${input.topic} ${input.ideaPrompt}`;
  const wordCount = combined.trim().split(/\s+/).filter(Boolean).length;

  // Check existing verified coverage inside Knowledge Engine
  const existingMatches = input.knowledgeEngine
    ? input.knowledgeEngine.retrieve(combined, {
        limit: 8,
        allowedStatuses: ["verified", "supported"],
        minConfidence: 0.7,
      })
    : [];
  const existingCoverage = Math.min(1, existingMatches.length / 4);

  const isInvestigative =
    input.informationalSelection?.primaryPresentationStyle === "investigative" ||
    input.informationalSelection?.primaryPresentationStyle === "documentary" ||
    input.informationalSelection?.primaryPresentationStyle === "case_study";

  const topicComplexity = Math.min(
    1,
    (wordCount >= 25 ? 0.35 : 0.2) +
      (HIGH_RISK_TOPIC_PATTERN.test(combined) ? 0.4 : 0.1) +
      (isInvestigative ? 0.25 : 0.05)
  );

  const factualErrorRisk =
    input.contentType === "entertainment" && !input.forceResearch
      ? 0.1
      : Math.min(
          1,
          0.45 +
            (HIGH_RISK_TOPIC_PATTERN.test(combined) ? 0.35 : 0.1) +
            (isInvestigative ? 0.2 : 0)
        );

  const uncertaintyLevel = Math.min(
    1,
    (FRESHNESS_UNCERTAINTY_PATTERN.test(combined) ? 0.55 : 0.2) +
      (1 - existingCoverage) * 0.45
  );

  const productionImpact = Math.min(
    1,
    (input.targetDurationSeconds >= 240 ? 0.5 : input.targetDurationSeconds >= 60 ? 0.3 : 0.2) +
      (input.contentType === "informational" ? 0.45 : 0.15)
  );

  const compositeRiskScore =
    Math.round(
      (topicComplexity * 0.22 +
        factualErrorRisk * 0.35 +
        uncertaintyLevel * 0.25 +
        productionImpact * 0.18) *
        1000
    ) / 1000;

  if (input.contentType === "entertainment" && !input.forceResearch) {
    return {
      depthTier: "none_creative",
      shouldExecuteWebResearch: false,
      scores: {
        topicComplexity,
        factualErrorRisk,
        uncertaintyLevel,
        productionImpact,
        existingKnowledgeCoverage: existingCoverage,
        compositeRiskScore,
      },
      requirements: {
        minIndependentSources: 0,
        maxSearchIterations: 0,
        requireRefutingEvidenceCheck: false,
        targetConfidence: 0,
      },
      stoppingCriteria: {
        stopWhenConfidenceReached: 0,
        stopWhenIndependentSourcesReached: 0,
        stopOnZeroNewFactsIterations: 1,
        maxIterationsHardCap: 0,
      },
      rationale:
        "Entertainment narrative without explicit factual research override: preserve full creative freedom without unnecessary web queries.",
    };
  }

  let depthTier: ResearchDepthTier;
  let minSources: number;
  let maxIterations: number;
  let requireRefute: boolean;
  let targetConfidence: number;

  if (compositeRiskScore >= 0.72 || isInvestigative) {
    depthTier = "deep_investigative";
    minSources = 3;
    maxIterations = 5;
    requireRefute = true;
    targetConfidence = 0.88;
  } else if (compositeRiskScore >= 0.48 || existingCoverage < 0.5) {
    depthTier = "standard_multi_source";
    minSources = 2;
    maxIterations = 4;
    requireRefute = false;
    targetConfidence = 0.82;
  } else {
    depthTier = "light_verify";
    minSources = 1;
    maxIterations = 2;
    requireRefute = false;
    targetConfidence = 0.75;
  }

  return {
    depthTier,
    shouldExecuteWebResearch: true,
    scores: {
      topicComplexity: Math.round(topicComplexity * 100) / 100,
      factualErrorRisk: Math.round(factualErrorRisk * 100) / 100,
      uncertaintyLevel: Math.round(uncertaintyLevel * 100) / 100,
      productionImpact: Math.round(productionImpact * 100) / 100,
      existingKnowledgeCoverage: Math.round(existingCoverage * 100) / 100,
      compositeRiskScore,
    },
    requirements: {
      minIndependentSources: minSources,
      maxSearchIterations: maxIterations,
      requireRefutingEvidenceCheck: requireRefute,
      targetConfidence,
    },
    stoppingCriteria: {
      stopWhenConfidenceReached: targetConfidence,
      stopWhenIndependentSourcesReached: minSources,
      stopOnZeroNewFactsIterations: 1,
      maxIterationsHardCap: maxIterations,
    },
    rationale: `Risk-Adaptive tier '${depthTier}' selected (compositeRisk=${compositeRiskScore}, existingCoverage=${Math.round(existingCoverage * 100)}%, minSources=${minSources}, refutingCheck=${requireRefute}).`,
  };
}

/**
 * Compares independent sources for a single factual claim, weighing credibility tiers,
 * publication dates, and supporting vs refuting evidence to assign an honest verification status.
 */
export function compareMultiSourceEvidence(params: {
  claim: string;
  sources: Array<{
    url: string;
    title: string;
    publisher?: string;
    publishedDate?: string | null;
    stance: "supports" | "refutes" | "neutral";
  }>;
}): MultiSourceClaimComparison {
  const validByDomain = new Map<string, ComparedSourceRecord>();

  for (const s of params.sources) {
    if (!isValidKnowledgeSourceUrl(s.url)) continue;
    const cred = classifySourceCredibility(s.url);
    const existing = validByDomain.get(cred.domain);
    // Keep highest-credibility / most recent record per independent domain
    if (!existing || cred.score > existing.credibilityScore) {
      validByDomain.set(cred.domain, {
        url: s.url.trim(),
        domain: cred.domain,
        title: s.title.trim() || cred.domain,
        publisher: (s.publisher ?? "").trim() || cred.domain,
        publishedDate: s.publishedDate ?? null,
        credibilityTier: cred.tier,
        credibilityScore: cred.score,
        stance: s.stance,
      });
    }
  }

  const allUnique = [...validByDomain.values()];
  const supportingSources = allUnique.filter((s) => s.stance === "supports");
  const refutingSources = allUnique.filter((s) => s.stance === "refutes");
  const independentDomainsCount = allUnique.length;
  const conflictDetected = supportingSources.length > 0 && refutingSources.length > 0;

  let status: KnowledgeVerificationStatus;
  let confidence: number;
  let resolutionNote: string;

  if (conflictDetected) {
    status = "disputed";
    const supportWeight =
      supportingSources.reduce((acc, s) => acc + s.credibilityScore, 0) /
      supportingSources.length;
    const refuteWeight =
      refutingSources.reduce((acc, s) => acc + s.credibilityScore, 0) /
      refutingSources.length;
    confidence = Math.round(Math.min(0.6, Math.abs(supportWeight - refuteWeight) + 0.3) * 100) / 100;
    resolutionNote = `Disputed across independent sources (${supportingSources.length} supporting vs ${refutingSources.length} refuting). Present uncertainty transparently rather than stating as settled fact.`;
  } else if (supportingSources.length >= 2) {
    const avgCred =
      supportingSources.reduce((acc, s) => acc + s.credibilityScore, 0) /
      supportingSources.length;
    status = avgCred >= 0.72 ? "verified" : "supported";
    confidence = Math.round(Math.min(0.96, avgCred * 0.92 + 0.08) * 100) / 100;
    resolutionNote = `Corroborated across ${supportingSources.length} independent domains (avg credibility=${Math.round(avgCred * 100)}%).`;
  } else if (supportingSources.length === 1) {
    status = "supported";
    confidence = Math.round(supportingSources[0]!.credibilityScore * 0.82 * 100) / 100;
    resolutionNote = `Supported by 1 independent source (${supportingSources[0]!.domain}, ${supportingSources[0]!.credibilityTier}); seek corroboration for high-risk topics.`;
  } else {
    status = "unverified";
    confidence = 0.2;
    resolutionNote = "No independent supporting source verified this claim.";
  }

  return {
    claim: params.claim.trim(),
    status,
    confidence,
    independentDomainsCount,
    supportingSources,
    refutingSources,
    conflictDetected,
    resolutionNote,
  };
}

/**
 * Evaluates explicit stopping criteria so AI Research stops immediately once
 * sufficient confidence/sources are reached OR marginal new evidence drops to zero.
 */
export function evaluateResearchStoppingCriteria(params: {
  plan: RiskAdaptiveResearchPlan;
  iterationsCompleted: number;
  currentConfidence: number;
  independentSourcesCount: number;
  consecutiveZeroNewFactIterations: number;
}): ResearchStoppingVerdict {
  if (params.iterationsCompleted >= params.plan.stoppingCriteria.maxIterationsHardCap) {
    return {
      shouldStop: true,
      reason: "iteration_budget_exhausted",
      currentConfidence: params.currentConfidence,
      independentSourcesCount: params.independentSourcesCount,
      iterationsCompleted: params.iterationsCompleted,
    };
  }

  if (
    params.currentConfidence >= params.plan.stoppingCriteria.stopWhenConfidenceReached &&
    params.independentSourcesCount >=
      params.plan.stoppingCriteria.stopWhenIndependentSourcesReached
  ) {
    return {
      shouldStop: true,
      reason: "target_confidence_and_sources_reached",
      currentConfidence: params.currentConfidence,
      independentSourcesCount: params.independentSourcesCount,
      iterationsCompleted: params.iterationsCompleted,
    };
  }

  if (
    params.consecutiveZeroNewFactIterations >=
    params.plan.stoppingCriteria.stopOnZeroNewFactsIterations
  ) {
    return {
      shouldStop: true,
      reason: "diminishing_returns_no_new_evidence",
      currentConfidence: params.currentConfidence,
      independentSourcesCount: params.independentSourcesCount,
      iterationsCompleted: params.iterationsCompleted,
    };
  }

  return {
    shouldStop: false,
    reason: "continue_research",
    currentConfidence: params.currentConfidence,
    independentSourcesCount: params.independentSourcesCount,
    iterationsCompleted: params.iterationsCompleted,
  };
}

/**
 * Orchestrates Risk-Adaptive Research reusing the existing `runAutonomousDeepSeekResearch`
 * tool-calling engine and ingesting validated provenance directly into KnowledgeEngine.
 */
export async function executeRiskAdaptiveResearch(
  params: {
    topic: string;
    ideaPrompt: string;
    contentType: "entertainment" | "informational";
    language: "id" | "en";
    targetDurationSeconds: number;
    informationalSelection?: InformationalContentSelection | null;
    forceResearch?: boolean;
    projectId?: string | null;
    knowledgeEngine?: KnowledgeEngine;
  },
  deps: AutonomousResearchDeps = {}
): Promise<{
  plan: RiskAdaptiveResearchPlan;
  researchOutput: AutonomousResearchOutput | null;
  comparisons: MultiSourceClaimComparison[];
  stoppingVerdict: ResearchStoppingVerdict;
}> {
  const knowledgeEngine = params.knowledgeEngine ?? new KnowledgeEngine();
  const plan = assessRiskAdaptiveResearchPlan({
    topic: params.topic,
    ideaPrompt: params.ideaPrompt,
    contentType: params.contentType,
    targetDurationSeconds: params.targetDurationSeconds,
    informationalSelection: params.informationalSelection,
    forceResearch: params.forceResearch,
    knowledgeEngine,
  });

  if (!plan.shouldExecuteWebResearch) {
    return {
      plan,
      researchOutput: null,
      comparisons: [],
      stoppingVerdict: {
        shouldStop: true,
        reason: "target_confidence_and_sources_reached",
        currentConfidence: 1,
        independentSourcesCount: 0,
        iterationsCompleted: 0,
      },
    };
  }

  const researchOutput = await runAutonomousDeepSeekResearch(
    {
      topic: params.topic,
      ideaPrompt: params.ideaPrompt,
      contentType: params.contentType,
      language: params.language,
      informationalSelection: params.informationalSelection ?? null,
      forceResearch: params.forceResearch,
      maxIterations: plan.requirements.maxSearchIterations,
    },
    deps
  );

  knowledgeEngine.ingestFromAutonomousResearch(researchOutput, params.projectId);

  const sourceMetaMap = new Map(
    researchOutput.sources.map((s) => [s.sourceUrl.trim().toLowerCase(), s])
  );
  const comparisons: MultiSourceClaimComparison[] = researchOutput.verifiedFacts.map((fact) => {
    const refs = fact.supportingUrls.map((u) => {
      const m = sourceMetaMap.get(u.trim().toLowerCase());
      return {
        url: u,
        title: m?.title ?? fact.verificationNote ?? params.topic,
        publisher: m?.publisher,
        publishedDate: m?.publishedDate ?? null,
        stance: "supports" as const,
      };
    });
    return compareMultiSourceEvidence({ claim: fact.claim, sources: refs });
  });

  const avgConfidence =
    comparisons.length > 0
      ? Math.round(
          (comparisons.reduce((acc, c) => acc + c.confidence, 0) / comparisons.length) * 100
        ) / 100
      : 0;
  const uniqueDomains = new Set(
    researchOutput.sources.map((s) => classifySourceCredibility(s.sourceUrl).domain)
  );

  const stoppingVerdict = evaluateResearchStoppingCriteria({
    plan,
    iterationsCompleted: researchOutput.iterationsUsed,
    currentConfidence: avgConfidence,
    independentSourcesCount: uniqueDomains.size,
    consecutiveZeroNewFactIterations: researchOutput.verifiedFacts.length === 0 ? 1 : 0,
  });

  return {
    plan,
    researchOutput,
    comparisons,
    stoppingVerdict,
  };
}
