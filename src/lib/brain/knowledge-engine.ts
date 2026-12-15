import crypto from "node:crypto";
import type { AutonomousResearchOutput } from "@/lib/research/types";

/**
 * Structured Knowledge Engine for SHAA AI Brain.
 *
 * Capabilities:
 *   - Structured facts & references with full source provenance, version, and timestamps
 *   - Strict separation of `fact`, `interpretation`, `hypothesis`, and `unverified`
 *   - Verification status lifecycle: `verified` | `supported` | `disputed` | `unverified`
 *   - Automatic conflict detection across independent sources (numeric/year & polarity checks)
 *   - Zero fabricated sources (rejects missing/non-HTTP/synthetic URLs for verified claims)
 *   - Relevance + confidence ranked retrieval bounded by token/item budget
 */

export type KnowledgeClaimKind =
  | "fact"
  | "interpretation"
  | "hypothesis"
  | "unverified";

export type KnowledgeVerificationStatus =
  | "verified"
  | "supported"
  | "disputed"
  | "unverified";

export interface KnowledgeSourceRef {
  title: string;
  url: string;
  publisher: string;
  publishedDate?: string | null;
  accessedAt: string;
}

export interface KnowledgeProvenance {
  ingestedBy: "autonomous_research" | "owner_verified" | "production_learning";
  projectId?: string | null;
  runId?: string | null;
  note?: string;
}

export interface KnowledgeEntry {
  id: string;
  topic: string;
  claim: string;
  claimKind: KnowledgeClaimKind;
  verificationStatus: KnowledgeVerificationStatus;
  confidence: number; // 0..1
  sources: KnowledgeSourceRef[];
  provenance: KnowledgeProvenance;
  tags: string[];
  version: number;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeConflictRecord {
  conflictId: string;
  entryAId: string;
  entryBId: string;
  reason: "numeric_mismatch" | "polarity_contradiction" | "explicit_dispute";
  summary: string;
  detectedAt: string;
}

export interface KnowledgeIngestInput {
  topic: string;
  claim: string;
  claimKind: KnowledgeClaimKind;
  verificationStatus: KnowledgeVerificationStatus;
  confidence: number;
  sources: KnowledgeSourceRef[];
  provenance: KnowledgeProvenance;
  tags?: string[];
  nowIso?: string;
}

export interface KnowledgeIngestOutcome {
  accepted: boolean;
  reason: string;
  entry: KnowledgeEntry | null;
  conflictsDetected: KnowledgeConflictRecord[];
}

const STOPWORDS = new Set([
  "yang", "dan", "di", "ke", "dari", "untuk", "dengan", "pada", "ini", "itu", "atau",
  "adalah", "dalam", "juga", "oleh", "agar", "karena", "saat", "bahwa", "secara",
  "the", "and", "for", "with", "that", "this", "from", "into", "about", "they",
  "their", "what", "when", "where", "which", "have", "been", "will", "were", "was",
  "are", "has", "had", "can", "all", "more", "than",
]);

const NEGATION_PATTERN = /\b(tidak|bukan|belum|tanpa|never|not|no|cannot|false|hoax|salah|keliru)\b/i;

const FAKE_SOURCE_HOST_PATTERN =
  /(^|\.)(fake|invalid|placeholder|localhost|127\.0\.0\.1|0\.0\.0\.0|fabricated|synthetic)\b/i;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function extractNumbers(text: string): string[] {
  const matches = text.match(/\b\d+(?:[.,]\d+)?\b/g);
  return matches ? [...new Set(matches.map((n) => n.replace(/,/g, "")))] : [];
}

function tokenOverlapRatio(a: string, b: string): number {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  return inter / Math.min(setA.size, setB.size);
}

export function isValidKnowledgeSourceUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    if (!parsed.hostname || !parsed.hostname.includes(".")) {
      return false;
    }
    if (FAKE_SOURCE_HOST_PATTERN.test(parsed.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function hashKnowledgeClaim(topic: string, claim: string): string {
  return crypto
    .createHash("sha256")
    .update(`${topic.toLowerCase().trim()}::${claim.toLowerCase().replace(/\s+/g, " ").trim()}`)
    .digest("hex")
    .slice(0, 24);
}

export class KnowledgeEngine {
  private readonly entries = new Map<string, KnowledgeEntry>();
  private readonly dirtyEntryIds = new Set<string>();
  private readonly conflicts: KnowledgeConflictRecord[] = [];

  constructor(initialEntries: KnowledgeEntry[] = []) {
    for (const e of initialEntries) {
      this.entries.set(e.id, { ...e, sources: [...e.sources], tags: [...e.tags] });
    }
  }

  /** Returns entries created or updated since hydration so repository persists deltas cleanly. */
  getDirtyEntries(): KnowledgeEntry[] {
    const out: KnowledgeEntry[] = [];
    for (const id of this.dirtyEntryIds) {
      const entry = this.entries.get(id);
      if (entry) out.push(entry);
    }
    return out;
  }

  clearDirtyEntries(): void {
    this.dirtyEntryIds.clear();
  }

  /**
   * Adds or updates a structured knowledge entry with strict anti-fabrication
   * and automatic conflict detection across existing entries.
   */
  upsertEntry(input: KnowledgeIngestInput): KnowledgeIngestOutcome {
    const now = input.nowIso ?? new Date().toISOString();
    const topic = input.topic.trim();
    const claim = input.claim.trim();

    if (topic.length < 2 || claim.length < 8) {
      return {
        accepted: false,
        reason: "Knowledge entry rejected: topic and claim must contain substantive text.",
        entry: null,
        conflictsDetected: [],
      };
    }

    // Strict anti-fabrication validation for sources
    const validSources: KnowledgeSourceRef[] = [];
    for (const src of input.sources ?? []) {
      if (!src.title.trim() || !isValidKnowledgeSourceUrl(src.url)) {
        return {
          accepted: false,
          reason: `Fabricated or invalid source reference rejected ('${src.url || "empty"}'). Only real http(s) references with valid titles are allowed.`,
          entry: null,
          conflictsDetected: [],
        };
      }
      validSources.push({
        title: src.title.trim(),
        url: src.url.trim(),
        publisher: src.publisher.trim() || new URL(src.url.trim()).hostname,
        publishedDate: src.publishedDate ?? null,
        accessedAt: src.accessedAt || now,
      });
    }

    // Verified or supported facts MUST have at least 1 real source (unless explicitly owner_verified)
    const isOwnerVerified = input.provenance.ingestedBy === "owner_verified";
    if (
      (input.verificationStatus === "verified" || input.verificationStatus === "supported") &&
      validSources.length === 0 &&
      !isOwnerVerified
    ) {
      return {
        accepted: false,
        reason:
          "Cannot store verified or supported knowledge without verifiable external source provenance.",
        entry: null,
        conflictsDetected: [],
      };
    }

    // Enforce strict separation: unverified status cannot masquerade as verified fact
    let effectiveKind = input.claimKind;
    let effectiveStatus = input.verificationStatus;
    if (effectiveStatus === "unverified" && effectiveKind === "fact") {
      effectiveKind = "unverified";
    }
    if (effectiveKind === "hypothesis" || effectiveKind === "interpretation") {
      if (effectiveStatus === "verified") {
        effectiveStatus = "supported";
      }
    }

    const clampedConfidence = Math.max(0, Math.min(1, Number(input.confidence) || 0));
    const contentHash = hashKnowledgeClaim(topic, claim);

    // Check existing exact hash -> increment version & merge sources cleanly
    for (const existing of this.entries.values()) {
      if (existing.contentHash === contentHash) {
        const mergedUrlSet = new Set(existing.sources.map((s) => s.url.toLowerCase()));
        const mergedSources = [...existing.sources];
        for (const s of validSources) {
          if (!mergedUrlSet.has(s.url.toLowerCase())) {
            mergedSources.push(s);
            mergedUrlSet.add(s.url.toLowerCase());
          }
        }
        const updated: KnowledgeEntry = {
          ...existing,
          claimKind: effectiveKind,
          verificationStatus:
            existing.verificationStatus === "disputed" ? "disputed" : effectiveStatus,
          confidence: Math.max(existing.confidence, clampedConfidence),
          sources: mergedSources,
          tags: [...new Set([...existing.tags, ...(input.tags ?? [])])],
          version: existing.version + 1,
          updatedAt: now,
        };
        this.entries.set(updated.id, updated);
        this.dirtyEntryIds.add(updated.id);
        return {
          accepted: true,
          reason: `Updated existing knowledge entry (v${updated.version}) with merged source provenance.`,
          entry: updated,
          conflictsDetected: [],
        };
      }
    }

    const newId = `ke_${contentHash.slice(0, 12)}_${this.entries.size + 1}`;
    const newEntry: KnowledgeEntry = {
      id: newId,
      topic,
      claim,
      claimKind: effectiveKind,
      verificationStatus: effectiveStatus,
      confidence: clampedConfidence,
      sources: validSources,
      provenance: input.provenance,
      tags: [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
      version: 1,
      contentHash,
      createdAt: now,
      updatedAt: now,
    };

    // Detect contradictions against existing knowledge on overlapping subjects
    const detected = this.detectConflictsAgainstExisting(newEntry, now);
    if (detected.length > 0) {
      newEntry.verificationStatus = "disputed";
      newEntry.confidence = Math.min(newEntry.confidence, 0.55);
      for (const c of detected) {
        this.conflicts.push(c);
        const other = this.entries.get(c.entryAId);
        if (other) {
          other.verificationStatus = "disputed";
          other.confidence = Math.min(other.confidence, 0.55);
          other.version += 1;
          other.updatedAt = now;
          this.dirtyEntryIds.add(other.id);
        }
      }
    }

    this.entries.set(newEntry.id, newEntry);
    this.dirtyEntryIds.add(newEntry.id);
    return {
      accepted: true,
      reason:
        detected.length > 0
          ? `Stored entry as 'disputed' after detecting ${detected.length} conflict(s) with existing knowledge.`
          : `Stored structured knowledge entry (${newEntry.claimKind} / ${newEntry.verificationStatus}).`,
      entry: newEntry,
      conflictsDetected: detected,
    };
  }

  private detectConflictsAgainstExisting(
    candidate: KnowledgeEntry,
    now: string
  ): KnowledgeConflictRecord[] {
    const conflicts: KnowledgeConflictRecord[] = [];
    const candNums = extractNumbers(candidate.claim);
    const candNeg = NEGATION_PATTERN.test(candidate.claim);

    for (const existing of this.entries.values()) {
      const topicOverlap = tokenOverlapRatio(
        `${candidate.topic} ${candidate.claim}`,
        `${existing.topic} ${existing.claim}`
      );
      if (topicOverlap < 0.45) continue;

      const existNums = extractNumbers(existing.claim);
      const existNeg = NEGATION_PATTERN.test(existing.claim);

      // 1. Numeric/date contradiction on substantially identical subject
      if (candNums.length > 0 && existNums.length > 0) {
        const hasCommonNumber = candNums.some((n) => existNums.includes(n));
        if (!hasCommonNumber && topicOverlap >= 0.5) {
          conflicts.push({
            conflictId: `kconf_${existing.id}_${candidate.id}`,
            entryAId: existing.id,
            entryBId: candidate.id,
            reason: "numeric_mismatch",
            summary: `Conflicting figures detected on '${candidate.topic}': [${existNums.join(", ")}] vs [${candNums.join(", ")}].`,
            detectedAt: now,
          });
          continue;
        }
      }

      // 2. Direct polarity contradiction (affirmative vs negated claim on overlapping tokens)
      if (candNeg !== existNeg && topicOverlap >= 0.55) {
        conflicts.push({
          conflictId: `kconf_${existing.id}_${candidate.id}`,
          entryAId: existing.id,
          entryBId: candidate.id,
          reason: "polarity_contradiction",
          summary: `Opposing polarity claims detected on '${candidate.topic}': "${existing.claim.slice(0, 80)}" vs "${candidate.claim.slice(0, 80)}".`,
          detectedAt: now,
        });
      }
    }

    return conflicts;
  }

  /**
   * Ingests verified facts and uncertain/conflicting points from Autonomous DeepSeek Research,
   * preserving exact separation between verified facts and unverified/disputed points.
   */
  ingestFromAutonomousResearch(
    research: AutonomousResearchOutput,
    projectId?: string | null
  ): {
    ingestedCount: number;
    rejectedCount: number;
    conflictsDetected: KnowledgeConflictRecord[];
  } {
    const sourceByUrl = new Map(
      research.sources.map((s) => [s.sourceUrl.trim().toLowerCase(), s])
    );
    let ingestedCount = 0;
    let rejectedCount = 0;
    const allConflicts: KnowledgeConflictRecord[] = [];

    for (const fact of research.verifiedFacts) {
      const matchedSources: KnowledgeSourceRef[] = [];
      for (const url of fact.supportingUrls) {
        const meta = sourceByUrl.get(url.trim().toLowerCase());
        if (isValidKnowledgeSourceUrl(url)) {
          matchedSources.push({
            title: meta?.title || fact.verificationNote || research.topic,
            url: url.trim(),
            publisher: meta?.publisher || new URL(url.trim()).hostname,
            publishedDate: meta?.publishedDate || null,
            accessedAt: meta?.accessedDate || new Date().toISOString(),
          });
        }
      }

      const distinctHosts = new Set(
        matchedSources.map((s) => {
          try {
            return new URL(s.url).hostname.replace(/^www\./, "").toLowerCase();
          } catch {
            return s.publisher.toLowerCase();
          }
        })
      );

      const status: KnowledgeVerificationStatus =
        distinctHosts.size >= 2 && fact.confidence === "high"
          ? "verified"
          : matchedSources.length >= 1
            ? "supported"
            : "unverified";

      const confidenceNum =
        fact.confidence === "high" ? 0.9 : fact.confidence === "medium" ? 0.72 : 0.45;

      const out = this.upsertEntry({
        topic: research.topic,
        claim: fact.claim,
        claimKind: status === "unverified" ? "unverified" : "fact",
        verificationStatus: status,
        confidence: confidenceNum,
        sources: matchedSources,
        provenance: {
          ingestedBy: "autonomous_research",
          projectId: projectId ?? null,
          note: fact.verificationNote,
        },
        tags: [research.contentType, research.language],
      });

      if (out.accepted) {
        ingestedCount += 1;
        allConflicts.push(...out.conflictsDetected);
      } else {
        rejectedCount += 1;
      }
    }

    // Store conflicting/uncertain points explicitly as `unverified` (NEVER as verified facts!)
    for (const uncertain of research.conflictingOrUncertainPoints) {
      if (uncertain.trim().length < 8) continue;
      const out = this.upsertEntry({
        topic: research.topic,
        claim: uncertain,
        claimKind: "unverified",
        verificationStatus: "unverified",
        confidence: 0.3,
        sources: [],
        provenance: {
          ingestedBy: "autonomous_research",
          projectId: projectId ?? null,
          note: "Flagged uncertain/conflicting during autonomous research",
        },
        tags: [research.contentType, "uncertain"],
      });
      if (out.accepted) ingestedCount += 1;
    }

    return { ingestedCount, rejectedCount, conflictsDetected: allConflicts };
  }

  /**
   * Relevance + confidence ranked knowledge retrieval with strict budget controls.
   */
  retrieve(
    query: string,
    options?: {
      limit?: number;
      minConfidence?: number;
      allowedStatuses?: KnowledgeVerificationStatus[];
      maxTotalChars?: number;
    }
  ): Array<{ entry: KnowledgeEntry; relevanceScore: number }> {
    const limit = Math.max(1, Math.min(30, options?.limit ?? 8));
    const minConfidence = options?.minConfidence ?? 0;
    const allowedSet = options?.allowedStatuses
      ? new Set(options.allowedStatuses)
      : null;
    const maxChars = options?.maxTotalChars ?? 4500;
    const qTokens = new Set(tokenize(query));

    if (qTokens.size === 0) return [];

    const scored: Array<{ entry: KnowledgeEntry; relevanceScore: number }> = [];
    for (const entry of this.entries.values()) {
      if (entry.confidence < minConfidence) continue;
      if (allowedSet && !allowedSet.has(entry.verificationStatus)) continue;

      const docTokens = tokenize(`${entry.topic} ${entry.claim} ${entry.tags.join(" ")}`);
      if (docTokens.length === 0) continue;

      let matches = 0;
      for (const dt of new Set(docTokens)) {
        if (qTokens.has(dt)) matches += 1;
      }
      if (matches === 0) continue;

      const lexicalScore = matches / Math.sqrt(qTokens.size * new Set(docTokens).size);
      const statusWeight =
        entry.verificationStatus === "verified"
          ? 1.25
          : entry.verificationStatus === "supported"
            ? 1.05
            : entry.verificationStatus === "disputed"
              ? 0.85
              : 0.6;
      const relevanceScore =
        Math.round(lexicalScore * statusWeight * (0.5 + entry.confidence * 0.5) * 1000) /
        1000;

      scored.push({ entry, relevanceScore });
    }

    scored.sort((a, b) => b.relevanceScore - a.relevanceScore);

    const bounded: Array<{ entry: KnowledgeEntry; relevanceScore: number }> = [];
    let usedChars = 0;
    for (const item of scored) {
      if (bounded.length >= limit) break;
      const len = item.entry.claim.length + item.entry.topic.length + 40;
      if (bounded.length > 0 && usedChars + len > maxChars) break;
      bounded.push(item);
      usedChars += len;
    }

    return bounded;
  }

  getAllEntries(): KnowledgeEntry[] {
    return [...this.entries.values()];
  }

  getConflicts(): KnowledgeConflictRecord[] {
    return [...this.conflicts];
  }

  getStats(): {
    totalEntries: number;
    verifiedCount: number;
    supportedCount: number;
    disputedCount: number;
    unverifiedCount: number;
    conflictsCount: number;
  } {
    const all = [...this.entries.values()];
    return {
      totalEntries: all.length,
      verifiedCount: all.filter((e) => e.verificationStatus === "verified").length,
      supportedCount: all.filter((e) => e.verificationStatus === "supported").length,
      disputedCount: all.filter((e) => e.verificationStatus === "disputed").length,
      unverifiedCount: all.filter((e) => e.verificationStatus === "unverified").length,
      conflictsCount: this.conflicts.length,
    };
  }
}
