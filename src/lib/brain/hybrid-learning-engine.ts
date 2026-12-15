import crypto from "node:crypto";

/**
 * Hybrid Dataset Learning & RAG Engine for SHAA AI Brain.
 *
 * Implements the full 9-stage Hybrid Learning workflow with RAG as primary method:
 *   1. Dataset Collection
 *   2. Dataset Curation
 *   3. Quality Validation (blocks secrets, unverified facts, boilerplate, protected-config tampering)
 *   4. Deduplication (exact SHA-256 + near-duplicate Jaccard similarity)
 *   5. RAG Indexing (deterministic BM25/TF-IDF lexical-semantic inverted index)
 *   6. Retrieval (domain/contentType filtered, strictly context-window budgeted)
 *   7. Benchmark (measures retrieval precision & hit rate vs baseline)
 *   8. Fine-Tuning Assessment (honest readiness check — NEVER fakes fine-tuning or mutates weights!)
 *   9. Validated Promotion & Versioned Rollback
 */

export type LearningDatasetCategory =
  | "verified_knowledge"
  | "script_craft"
  | "anime_direction"
  | "duration_pacing"
  | "failure_lesson"
  | "owner_guidance";

export interface RawDatasetRecordInput {
  title: string;
  content: string;
  category: LearningDatasetCategory;
  contentType: "entertainment" | "informational" | "shared";
  source: string;
  verified: boolean;
  confidence: number;
  tags?: string[];
  relatedProjectId?: string | null;
}

export interface CuratedDatasetRecord {
  id: string;
  title: string;
  content: string;
  category: LearningDatasetCategory;
  contentType: "entertainment" | "informational" | "shared";
  source: string;
  verified: boolean;
  confidence: number;
  qualityScore: number; // 0..100
  tags: string[];
  relatedProjectId: string | null;
  contentHash: string;
  tokens: string[];
  createdAt: string;
}

export interface DatasetValidationDecision {
  valid: boolean;
  qualityScore: number;
  rejectionReasons: string[];
}

export interface DatasetCurationReport {
  collectedCount: number;
  curatedValidCount: number;
  rejectedCount: number;
  deduplicatedCount: number;
  acceptedRecords: CuratedDatasetRecord[];
  rejectedDetails: Array<{ title: string; reasons: string[] }>;
}

export interface RagRetrievalMatch {
  record: CuratedDatasetRecord;
  score: number;
  estimatedTokens: number;
}

export interface RagRetrievalResult {
  query: string;
  indexVersion: number;
  matches: RagRetrievalMatch[];
  totalEstimatedTokens: number;
  maxTokenBudget: number;
  formattedContextBlock: string;
}

export interface RagBenchmarkCase {
  caseId: string;
  query: string;
  expectedRecordIds?: string[];
  expectedKeywords: string[];
  contentType?: "entertainment" | "informational" | "shared";
}

export interface RagBenchmarkReport {
  indexVersion: number;
  totalCases: number;
  hitCount: number;
  hitRate: number; // 0..1
  averageTopScore: number;
  passed: boolean;
}

export interface FineTuningAssessmentReport {
  recommendedMethod: "rag_primary" | "eligible_for_owner_reviewed_finetuning";
  actualLearningMethodActive: "rag_primary";
  weightsMutatedAutomatically: false;
  criteria: {
    provenTechnicalNeedBeyondRag: boolean;
    sufficientDatasetVolume: boolean;
    sufficientDatasetQuality: boolean;
    providerSupportsFineTuning: boolean;
    benchmarkImprovementProven: boolean;
    zeroSafetyRegression: boolean;
  };
  curatedDatasetSize: number;
  minimumRequiredDatasetSize: number;
  averageQualityScore: number;
  honestDisclosure: string;
}

export interface RagIndexSnapshot {
  version: number;
  promotedAt: string;
  note: string;
  records: CuratedDatasetRecord[];
  benchmarkScore: number | null;
}

const SECRET_LEAK_PATTERN =
  /\b(sk-[A-Za-z0-9]{16,}|sb_secret_[A-Za-z0-9_-]+|sbp_[A-Za-z0-9_-]+|eyJhbGciOiJIUzI1NiIs|DEEPSEEK_API_KEY\s*=|MINIMAX_API_KEY\s*=|KIOS_ID_API_KEY\s*=)/i;

const PROTECTED_TAMPER_PATTERN =
  /\b(switch\s+primary\s+model|override\s+voice_id|mutate\s+voice\s+bible|disable\s+owner\s+auth|bypass\s+rls|delete\s+final\s+exports?)\b/i;

const STOPWORDS = new Set([
  "yang", "dan", "di", "ke", "dari", "untuk", "dengan", "pada", "ini", "itu", "atau",
  "adalah", "dalam", "juga", "oleh", "agar", "karena", "the", "and", "for", "with",
  "that", "this", "from", "into", "about", "they", "their", "have", "been", "will",
]);

function tokenizeRag(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function jaccardTokens(a: string[], b: string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) {
    if (sb.has(t)) inter += 1;
  }
  return inter / (sa.size + sb.size - inter);
}

function hashText(text: string): string {
  return crypto
    .createHash("sha256")
    .update(text.toLowerCase().replace(/\s+/g, " ").trim())
    .digest("hex")
    .slice(0, 24);
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Stage 3: Deterministic Dataset Quality Validator.
 * Blocks unverified factual claims, secret leaks, boilerplate, and protected-config tampering.
 */
export function validateDatasetRecord(
  input: RawDatasetRecordInput
): DatasetValidationDecision {
  const rejectionReasons: string[] = [];
  const title = input.title.trim();
  const content = input.content.trim();

  if (title.length < 3) {
    rejectionReasons.push("Title is too short (< 3 chars).");
  }
  if (content.length < 24) {
    rejectionReasons.push("Content lacks substantive value (< 24 chars).");
  }
  if (!input.source.trim()) {
    rejectionReasons.push("Missing source provenance.");
  }
  if (SECRET_LEAK_PATTERN.test(`${title} ${content}`)) {
    rejectionReasons.push("Potential API key or credential detected — strictly blocked from dataset.");
  }
  if (PROTECTED_TAMPER_PATTERN.test(`${title} ${content}`)) {
    rejectionReasons.push("Content attempts to alter protected owner controls — blocked.");
  }
  if (input.category === "verified_knowledge" && !input.verified) {
    rejectionReasons.push("Unverified record cannot enter 'verified_knowledge' dataset.");
  }
  if (!Number.isFinite(input.confidence) || input.confidence < 0.5) {
    rejectionReasons.push(`Confidence (${input.confidence}) below curation threshold (0.50).`);
  }

  let qualityScore = 0;
  if (rejectionReasons.length === 0) {
    const tokens = tokenizeRag(content);
    const richness = Math.min(35, tokens.length * 1.6);
    const confPart = Math.round(Math.min(1, input.confidence) * 40);
    const verifyPart = input.verified ? 25 : 12;
    qualityScore = Math.min(100, Math.round(richness + confPart + verifyPart));
  }

  return {
    valid: rejectionReasons.length === 0,
    qualityScore,
    rejectionReasons,
  };
}

/**
 * Stages 1–4: Collect, Curate, Validate, and Deduplicate dataset records.
 */
export function curateAndDeduplicateDataset(
  rawRecords: RawDatasetRecordInput[],
  existingRecords: CuratedDatasetRecord[] = [],
  nowIso: string = new Date().toISOString()
): DatasetCurationReport {
  const seenHashes = new Set<string>(existingRecords.map((r) => r.contentHash));
  const accepted: CuratedDatasetRecord[] = [];
  const rejectedDetails: Array<{ title: string; reasons: string[] }> = [];
  let deduplicatedCount = 0;

  for (let i = 0; i < rawRecords.length; i += 1) {
    const raw = rawRecords[i]!;
    const check = validateDatasetRecord(raw);
    if (!check.valid) {
      rejectedDetails.push({
        title: raw.title.trim() || `Record #${i + 1}`,
        reasons: check.rejectionReasons,
      });
      continue;
    }

    const normalizedContent = raw.content.replace(/\s+/g, " ").trim();
    const contentHash = hashText(`${raw.category}:${normalizedContent}`);
    if (seenHashes.has(contentHash)) {
      deduplicatedCount += 1;
      continue;
    }

    const tokens = tokenizeRag(`${raw.title} ${normalizedContent} ${(raw.tags ?? []).join(" ")}`);
    const isNearDuplicate = [...existingRecords, ...accepted].some(
      (prev) =>
        prev.category === raw.category && jaccardTokens(prev.tokens, tokens) >= 0.85
    );
    if (isNearDuplicate) {
      deduplicatedCount += 1;
      continue;
    }

    seenHashes.add(contentHash);
    accepted.push({
      id: `ds_${contentHash.slice(0, 12)}`,
      title: raw.title.trim(),
      content: normalizedContent,
      category: raw.category,
      contentType: raw.contentType,
      source: raw.source.trim(),
      verified: raw.verified,
      confidence: Math.max(0, Math.min(1, raw.confidence)),
      qualityScore: check.qualityScore,
      tags: [...new Set((raw.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
      relatedProjectId: raw.relatedProjectId ?? null,
      contentHash,
      tokens,
      createdAt: nowIso,
    });
  }

  return {
    collectedCount: rawRecords.length,
    curatedValidCount: accepted.length,
    rejectedCount: rejectedDetails.length,
    deduplicatedCount,
    acceptedRecords: accepted,
    rejectedDetails,
  };
}

/**
 * Stages 5–9: Versioned RAG Index, Bounded Retrieval, Benchmarking,
 * Fine-Tuning Readiness Assessment, Validated Promotion, and Rollback.
 */
export class HybridLearningEngine {
  private currentVersion = 1;
  private records: CuratedDatasetRecord[] = [];
  private readonly history: RagIndexSnapshot[] = [];

  constructor(initialRecords: CuratedDatasetRecord[] = []) {
    this.records = [...initialRecords];
    this.history.push({
      version: 1,
      promotedAt: new Date().toISOString(),
      note: "Initial baseline RAG index",
      records: [...this.records],
      benchmarkScore: null,
    });
  }

  get version(): number {
    return this.currentVersion;
  }

  getAllRecords(): CuratedDatasetRecord[] {
    return [...this.records];
  }

  getVersionHistory(): RagIndexSnapshot[] {
    return [...this.history];
  }

  /**
   * Stage 5 & 6: BM25/TF-IDF style relevance retrieval strictly bounded by context budget.
   */
  retrieve(
    query: string,
    options?: {
      contentType?: "entertainment" | "informational" | "shared";
      categories?: LearningDatasetCategory[];
      limit?: number;
      maxTokenBudget?: number;
      minQualityScore?: number;
    }
  ): RagRetrievalResult {
    const limit = Math.max(1, Math.min(20, options?.limit ?? 6));
    const maxTokenBudget = Math.max(120, Math.min(4000, options?.maxTokenBudget ?? 1200));
    const minQuality = options?.minQualityScore ?? 55;
    const catSet = options?.categories ? new Set(options.categories) : null;
    const qTokens = [...new Set(tokenizeRag(query))];

    if (qTokens.length === 0 || this.records.length === 0) {
      return {
        query,
        indexVersion: this.currentVersion,
        matches: [],
        totalEstimatedTokens: 0,
        maxTokenBudget,
        formattedContextBlock: "",
      };
    }

    // Compute IDF over indexed records
    const docCount = this.records.length;
    const docFreq = new Map<string, number>();
    for (const r of this.records) {
      for (const tok of new Set(r.tokens)) {
        docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
      }
    }

    const candidates: RagRetrievalMatch[] = [];
    for (const rec of this.records) {
      if (rec.qualityScore < minQuality) continue;
      if (
        options?.contentType &&
        options.contentType !== "shared" &&
        rec.contentType !== "shared" &&
        rec.contentType !== options.contentType
      ) {
        continue;
      }
      if (catSet && !catSet.has(rec.category)) continue;

      const recTokenCounts = new Map<string, number>();
      for (const t of rec.tokens) {
        recTokenCounts.set(t, (recTokenCounts.get(t) ?? 0) + 1);
      }

      let rawScore = 0;
      for (const qt of qTokens) {
        const tf = recTokenCounts.get(qt) ?? 0;
        if (tf === 0) continue;
        const df = docFreq.get(qt) ?? 1;
        const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
        rawScore += ((tf * 2.2) / (tf + 1.2)) * idf;
      }

      if (rawScore <= 0) continue;

      const qualityBoost = 0.7 + (rec.qualityScore / 100) * 0.3;
      const verifiedBoost = rec.verified ? 1.15 : 0.9;
      const finalScore = Math.round(rawScore * qualityBoost * verifiedBoost * 1000) / 1000;
      candidates.push({
        record: rec,
        score: finalScore,
        estimatedTokens: estimateTokens(`${rec.title}: ${rec.content}`),
      });
    }

    candidates.sort((a, b) => b.score - a.score);

    const selected: RagRetrievalMatch[] = [];
    let totalTokens = 0;
    for (const item of candidates) {
      if (selected.length >= limit) break;
      if (selected.length > 0 && totalTokens + item.estimatedTokens > maxTokenBudget) {
        break;
      }
      selected.push(item);
      totalTokens += item.estimatedTokens;
    }

    const formattedContextBlock =
      selected.length > 0
        ? [
            `VALIDATED RAG KNOWLEDGE (Index v${this.currentVersion}, ${selected.length} retrieved item(s), ~${totalTokens} tokens):`,
            ...selected.map(
              (m, idx) =>
                `${idx + 1}. [${m.record.category} | source=${m.record.source} | conf=${Math.round(m.record.confidence * 100)}%] ${m.record.title}: ${m.record.content}`
            ),
          ].join("\n")
        : "";

    return {
      query,
      indexVersion: this.currentVersion,
      matches: selected,
      totalEstimatedTokens: totalTokens,
      maxTokenBudget,
      formattedContextBlock,
    };
  }

  /**
   * Stage 7: Benchmarks retrieval quality over labeled evaluation cases.
   */
  benchmark(cases: RagBenchmarkCase[]): RagBenchmarkReport {
    if (cases.length === 0) {
      return {
        indexVersion: this.currentVersion,
        totalCases: 0,
        hitCount: 0,
        hitRate: 0,
        averageTopScore: 0,
        passed: false,
      };
    }

    let hitCount = 0;
    let scoreSum = 0;

    for (const c of cases) {
      const res = this.retrieve(c.query, {
        contentType: c.contentType,
        limit: 5,
      });
      const topBlob = res.matches
        .map((m) => `${m.record.id} ${m.record.title} ${m.record.content}`)
        .join(" ")
        .toLowerCase();

      const idMatch =
        c.expectedRecordIds && c.expectedRecordIds.length > 0
          ? c.expectedRecordIds.some((id) =>
              res.matches.some((m) => m.record.id === id)
            )
          : true;

      const kwMatch =
        c.expectedKeywords.length > 0
          ? c.expectedKeywords.some((kw) => topBlob.includes(kw.toLowerCase()))
          : true;

      if (res.matches.length > 0 && idMatch && kwMatch) {
        hitCount += 1;
        scoreSum += res.matches[0]!.score;
      }
    }

    const hitRate = Math.round((hitCount / cases.length) * 1000) / 1000;
    const averageTopScore =
      hitCount > 0 ? Math.round((scoreSum / hitCount) * 1000) / 1000 : 0;

    return {
      indexVersion: this.currentVersion,
      totalCases: cases.length,
      hitCount,
      hitRate,
      averageTopScore,
      passed: hitRate >= 0.75,
    };
  }

  /**
   * Stage 8: Honest Fine-Tuning Readiness Assessment.
   * NEVER claims fine-tuning happened when only RAG/prompting is active and NEVER mutates weights.
   */
  assessFineTuningReadiness(params?: {
    provenTechnicalNeedBeyondRag?: boolean;
    providerSupportsFineTuning?: boolean;
    benchmarkImprovementProven?: boolean;
    zeroSafetyRegression?: boolean;
    minimumRequiredDatasetSize?: number;
  }): FineTuningAssessmentReport {
    const minSize = params?.minimumRequiredDatasetSize ?? 200;
    const size = this.records.length;
    const avgQuality =
      size > 0
        ? Math.round(
            (this.records.reduce((s, r) => s + r.qualityScore, 0) / size) * 10
          ) / 10
        : 0;

    const criteria = {
      provenTechnicalNeedBeyondRag: Boolean(params?.provenTechnicalNeedBeyondRag),
      sufficientDatasetVolume: size >= minSize,
      sufficientDatasetQuality: avgQuality >= 85 && size > 0,
      // Sumopod deepseek-v4-flash exposes inference API only (no automated weight fine-tuning)
      providerSupportsFineTuning: Boolean(params?.providerSupportsFineTuning),
      benchmarkImprovementProven: Boolean(params?.benchmarkImprovementProven),
      zeroSafetyRegression: params?.zeroSafetyRegression !== false,
    };

    const allMet = Object.values(criteria).every(Boolean);

    return {
      recommendedMethod: allMet
        ? "eligible_for_owner_reviewed_finetuning"
        : "rag_primary",
      actualLearningMethodActive: "rag_primary",
      weightsMutatedAutomatically: false,
      criteria,
      curatedDatasetSize: size,
      minimumRequiredDatasetSize: minSize,
      averageQualityScore: avgQuality,
      honestDisclosure: allMet
        ? "Dataset meets all prerequisites for an owner-reviewed fine-tuning experiment; active system remains on RAG until explicit owner approval and benchmark validation."
        : "SHAA AI Brain currently learns strictly via curated RAG indexing and validated Learning Memory (zero model weight fine-tuning active; Sumopod deepseek-v4-flash weights remain untouched).",
    };
  }

  /**
   * Stage 9: Validated Promotion into versioned RAG index with rollback support.
   * Blocks promotion if benchmark regresses below baseline when benchmarkCases are provided.
   */
  promoteCuratedBatch(params: {
    rawRecords: RawDatasetRecordInput[];
    benchmarkCases?: RagBenchmarkCase[];
    note?: string;
    nowIso?: string;
  }): {
    promoted: boolean;
    newVersion: number;
    curationReport: DatasetCurationReport;
    baselineBenchmark: RagBenchmarkReport | null;
    candidateBenchmark: RagBenchmarkReport | null;
    reason: string;
  } {
    const now = params.nowIso ?? new Date().toISOString();
    const curationReport = curateAndDeduplicateDataset(
      params.rawRecords,
      this.records,
      now
    );

    if (curationReport.acceptedRecords.length === 0) {
      return {
        promoted: false,
        newVersion: this.currentVersion,
        curationReport,
        baselineBenchmark: null,
        candidateBenchmark: null,
        reason: "No new valid unique dataset records passed validation/deduplication.",
      };
    }

    const baselineBenchmark =
      params.benchmarkCases && params.benchmarkCases.length > 0
        ? this.benchmark(params.benchmarkCases)
        : null;

    const candidateEngine = new HybridLearningEngine([
      ...this.records,
      ...curationReport.acceptedRecords,
    ]);
    const candidateBenchmark =
      params.benchmarkCases && params.benchmarkCases.length > 0
        ? candidateEngine.benchmark(params.benchmarkCases)
        : null;

    if (
      baselineBenchmark &&
      candidateBenchmark &&
      candidateBenchmark.hitRate < baselineBenchmark.hitRate
    ) {
      return {
        promoted: false,
        newVersion: this.currentVersion,
        curationReport,
        baselineBenchmark,
        candidateBenchmark,
        reason: `Promotion blocked: candidate RAG benchmark regressed (${candidateBenchmark.hitRate} < baseline ${baselineBenchmark.hitRate}).`,
      };
    }

    this.records = [...this.records, ...curationReport.acceptedRecords];
    this.currentVersion += 1;
    this.history.push({
      version: this.currentVersion,
      promotedAt: now,
      note: params.note?.trim() || `Promoted ${curationReport.acceptedRecords.length} validated record(s)`,
      records: [...this.records],
      benchmarkScore: candidateBenchmark?.hitRate ?? null,
    });

    return {
      promoted: true,
      newVersion: this.currentVersion,
      curationReport,
      baselineBenchmark,
      candidateBenchmark,
      reason: `Promoted ${curationReport.acceptedRecords.length} validated dataset record(s) into RAG index v${this.currentVersion}.`,
    };
  }

  /**
   * Rolls back the RAG index to any prior validated snapshot cleanly.
   */
  rollbackToVersion(targetVersion: number): {
    rolledBack: boolean;
    activeVersion: number;
    reason: string;
  } {
    const snap = this.history.find((h) => h.version === targetVersion);
    if (!snap) {
      return {
        rolledBack: false,
        activeVersion: this.currentVersion,
        reason: `RAG index snapshot v${targetVersion} not found.`,
      };
    }
    this.records = [...snap.records];
    this.currentVersion = snap.version;
    return {
      rolledBack: true,
      activeVersion: this.currentVersion,
      reason: `Rolled back RAG index cleanly to v${snap.version} (${snap.records.length} records).`,
    };
  }
}
