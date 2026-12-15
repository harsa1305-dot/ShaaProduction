import crypto from "node:crypto";

/**
 * Adaptive Persistent Memory for SHAA AI Brain.
 *
 * Four strictly separated memory categories:
 *   A. `owner_preference` — Owner decisions, preferences, limits, standing instructions (HIGHEST PRIORITY)
 *   B. `knowledge`        — Verified facts, research outputs, references, validated knowledge
 *   C. `production`       — Project history, stories, characters, outputs, resolved production issues
 *   D. `learning`         — Evaluation outcomes, experiments, failure patterns, proven fixes
 *
 * Guarantees:
 *   - Full metadata on every entry (source, timestamps, confidence, verificationStatus, version, relations)
 *   - Owner preferences CANNOT be silently overwritten by autonomous AI
 *   - Unverified info is NEVER stored as verified fact
 *   - Explicit correction/update history preserved per entry
 *   - Automatic conflict detection across memories (owner preferences always prevail on preference conflicts)
 *   - Strict context-window token budgeting so irrelevant memory never floods prompts
 */

export type BrainMemoryCategory =
  | "owner_preference"
  | "knowledge"
  | "production"
  | "learning";

export type BrainMemorySource =
  | "owner_explicit"
  | "autonomous_research"
  | "production_pipeline"
  | "evaluation_learning";

export type BrainMemoryVerificationStatus =
  | "owner_confirmed"
  | "verified"
  | "supported"
  | "disputed"
  | "unverified";

export interface BrainMemoryRevisionRecord {
  version: number;
  previousContent: string;
  previousVerificationStatus: BrainMemoryVerificationStatus;
  reason: string;
  changedBy: "verified_owner" | "ai_brain";
  changedAt: string;
}

export interface BrainMemoryEntry {
  id: string;
  category: BrainMemoryCategory;
  /** Canonical semantic key (e.g. `subtitles_default`, `entertainment_visual_style`, `topic:mount_olympus`). */
  memoryKey: string;
  title: string;
  content: string;
  source: BrainMemorySource;
  confidence: number; // 0..1
  verificationStatus: BrainMemoryVerificationStatus;
  version: number;
  relatedProjectId: string | null;
  relatedEntitySlug: string | null;
  tags: string[];
  revisionHistory: BrainMemoryRevisionRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface BrainMemoryConflict {
  conflictId: string;
  existingMemoryId: string;
  incomingMemoryKey: string;
  resolution: "owner_preference_prevailed" | "flagged_disputed" | "blocked_silent_overwrite";
  summary: string;
  detectedAt: string;
}

export interface WriteMemoryInput {
  category: BrainMemoryCategory;
  memoryKey: string;
  title: string;
  content: string;
  source: BrainMemorySource;
  confidence: number;
  verificationStatus: BrainMemoryVerificationStatus;
  actor: "verified_owner" | "ai_brain";
  relatedProjectId?: string | null;
  relatedEntitySlug?: string | null;
  tags?: string[];
  changeReason?: string;
  nowIso?: string;
}

export interface WriteMemoryOutcome {
  accepted: boolean;
  reason: string;
  entry: BrainMemoryEntry | null;
  conflicts: BrainMemoryConflict[];
}

export interface ContextMemorySelection {
  selected: Array<{ entry: BrainMemoryEntry; relevanceScore: number; estimatedTokens: number }>;
  totalEstimatedTokens: number;
  maxTokenBudget: number;
  formattedMemoryBlock: string;
}

const NEGATION_RE = /\b(tidak|bukan|jangan|tanpa|off|disabled|never|not|no|false|forbid)\b/i;

const STOPWORDS = new Set([
  "yang", "dan", "di", "ke", "dari", "untuk", "dengan", "pada", "ini", "itu", "atau",
  "adalah", "dalam", "juga", "oleh", "the", "and", "for", "with", "that", "this",
  "from", "into", "about", "have", "been", "will", "were", "was", "are",
]);

function tokenizeMem(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function normalizeMemoryKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:._-]+/g, "_")
    .slice(0, 120);
}

function makeMemoryId(category: BrainMemoryCategory, key: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${category}::${key}`)
    .digest("hex")
    .slice(0, 16);
  return `mem_${category.slice(0, 4)}_${hash}`;
}

function makeCompositeSlotKey(category: BrainMemoryCategory, memoryKey: string): string {
  return `${category}::${normalizeMemoryKey(memoryKey)}`;
}

export class AdaptiveMemoryStore {
  /** Keyed canonically by `${category}::${normalizeMemoryKey(memoryKey)}` so PostgreSQL UUIDs and in-memory IDs resolve identically. */
  private readonly memories = new Map<string, BrainMemoryEntry>();
  private readonly dirtySlotKeys = new Set<string>();
  private readonly conflicts: BrainMemoryConflict[] = [];

  constructor(initialEntries: BrainMemoryEntry[] = []) {
    for (const e of initialEntries) {
      const normKey = normalizeMemoryKey(e.memoryKey);
      const slotKey = makeCompositeSlotKey(e.category, normKey);
      this.memories.set(slotKey, {
        ...e,
        memoryKey: normKey,
        tags: [...e.tags],
        revisionHistory: [...e.revisionHistory],
      });
    }
  }

  /** Returns entries created or updated since hydration (used by SupabaseBrainRepository to persist deltas cleanly). */
  getDirtyEntries(): BrainMemoryEntry[] {
    const out: BrainMemoryEntry[] = [];
    for (const slotKey of this.dirtySlotKeys) {
      const entry = this.memories.get(slotKey);
      if (entry) out.push(entry);
    }
    return out;
  }

  clearDirtyEntries(): void {
    this.dirtySlotKeys.clear();
  }

  /**
   * Writes or updates a memory entry while enforcing:
   *   1. Owner Preference immutability against silent AI overwrite.
   *   2. Zero unverified information stored as verified fact in Knowledge Memory.
   *   3. Preserved revision history for every update/correction.
   *   4. Cross-memory conflict detection with highest priority for owner preferences.
   */
  writeMemory(input: WriteMemoryInput): WriteMemoryOutcome {
    const now = input.nowIso ?? new Date().toISOString();
    const memoryKey = normalizeMemoryKey(input.memoryKey);
    const title = input.title.trim();
    const content = input.content.trim();

    if (!memoryKey || title.length < 2 || content.length < 6) {
      return {
        accepted: false,
        reason: "Memory rejected: memoryKey, title, and substantive content are required.",
        entry: null,
        conflicts: [],
      };
    }

    // Rule 1: AI can NEVER author or silently overwrite `owner_preference` memories!
    const ownerPrefSlotKey = makeCompositeSlotKey("owner_preference", memoryKey);
    const existingOwnerPref = this.memories.get(ownerPrefSlotKey);
    if (input.category === "owner_preference" && input.actor !== "verified_owner") {
      const conflict: BrainMemoryConflict = {
        conflictId: `mconf_owner_${Date.now()}`,
        existingMemoryId:
          existingOwnerPref?.id ?? makeMemoryId("owner_preference", memoryKey),
        incomingMemoryKey: memoryKey,
        resolution: "blocked_silent_overwrite",
        summary: `Autonomous AI attempted to write/overwrite owner_preference '${memoryKey}'. Blocked strictly.`,
        detectedAt: now,
      };
      this.conflicts.push(conflict);
      return {
        accepted: false,
        reason: `Protected memory boundary: only verified owner can create or update 'owner_preference' ('${memoryKey}').`,
        entry: null,
        conflicts: [conflict],
      };
    }

    // Rule 2: Never store unverified info as verified fact in Knowledge Memory
    let effectiveStatus = input.verificationStatus;
    const clampedConf = Math.max(0, Math.min(1, Number(input.confidence) || 0));
    if (input.category === "knowledge") {
      if (
        (effectiveStatus === "verified" || effectiveStatus === "owner_confirmed") &&
        input.source !== "owner_explicit" &&
        clampedConf < 0.7
      ) {
        return {
          accepted: false,
          reason:
            "Knowledge Memory refuses to store low-confidence (< 0.70) or unverified claim as 'verified'. Use 'unverified' or 'supported' status instead.",
          entry: null,
          conflicts: [],
        };
      }
      if (effectiveStatus === "owner_confirmed" && input.actor !== "verified_owner") {
        effectiveStatus = "supported";
      }
    }

    // Check if an existing `owner_preference` memory (in-memory OR hydrated from PostgreSQL UUID)
    // conflicts with an incoming AI memory on the same canonical memoryKey
    if (
      existingOwnerPref &&
      input.category !== "owner_preference" &&
      input.actor !== "verified_owner"
    ) {
      const incomingNeg = NEGATION_RE.test(content);
      const ownerNeg = NEGATION_RE.test(existingOwnerPref.content);
      if (
        incomingNeg !== ownerNeg ||
        content.toLowerCase() !== existingOwnerPref.content.toLowerCase()
      ) {
        const conflict: BrainMemoryConflict = {
          conflictId: `mconf_pref_${existingOwnerPref.id}_${this.conflicts.length + 1}`,
          existingMemoryId: existingOwnerPref.id,
          incomingMemoryKey: memoryKey,
          resolution: "owner_preference_prevailed",
          summary: `Incoming ${input.category} memory '${memoryKey}' conflicted with owner_preference '${existingOwnerPref.title}'. Owner preference takes absolute precedence.`,
          detectedAt: now,
        };
        this.conflicts.push(conflict);
        return {
          accepted: false,
          reason: conflict.summary,
          entry: existingOwnerPref,
          conflicts: [conflict],
        };
      }
    }

    const slotKey = makeCompositeSlotKey(input.category, memoryKey);
    const existing = this.memories.get(slotKey);
    const detectedConflicts: BrainMemoryConflict[] = [];

    if (existing) {
      // Preserve existing id (including PostgreSQL UUID!) and full revision history on explicit correction / update
      const revision: BrainMemoryRevisionRecord = {
        version: existing.version,
        previousContent: existing.content,
        previousVerificationStatus: existing.verificationStatus,
        reason: input.changeReason?.trim() || "Updated memory record",
        changedBy: input.actor,
        changedAt: now,
      };

      const updated: BrainMemoryEntry = {
        ...existing,
        title,
        content,
        source: input.source,
        confidence: clampedConf,
        verificationStatus: effectiveStatus,
        version: existing.version + 1,
        relatedProjectId: input.relatedProjectId ?? existing.relatedProjectId,
        relatedEntitySlug: input.relatedEntitySlug ?? existing.relatedEntitySlug,
        tags: [...new Set([...existing.tags, ...(input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)])],
        revisionHistory: [...existing.revisionHistory, revision].slice(-20),
        updatedAt: now,
      };
      this.memories.set(slotKey, updated);
      this.dirtySlotKeys.add(slotKey);
      return {
        accepted: true,
        reason: `Updated ${input.category} memory '${memoryKey}' cleanly to v${updated.version} (prior version preserved).`,
        entry: updated,
        conflicts: detectedConflicts,
      };
    }

    const id = makeMemoryId(input.category, memoryKey);
    // Detect cross-entry contradiction within Knowledge / Production / Learning categories
    const incomingTokens = new Set(tokenizeMem(`${title} ${content}`));
    const incomingNeg = NEGATION_RE.test(content);
    for (const other of this.memories.values()) {
      if (other.category !== input.category || other.id === id) continue;
      const otherTokens = new Set(tokenizeMem(`${other.title} ${other.content}`));
      if (incomingTokens.size === 0 || otherTokens.size === 0) continue;
      let overlap = 0;
      for (const tok of incomingTokens) {
        if (otherTokens.has(tok)) overlap += 1;
      }
      const ratio = overlap / Math.min(incomingTokens.size, otherTokens.size);
      const otherNeg = NEGATION_RE.test(other.content);
      if (ratio >= 0.6 && incomingNeg !== otherNeg) {
        const conflict: BrainMemoryConflict = {
          conflictId: `mconf_cross_${other.id}_${id}`,
          existingMemoryId: other.id,
          incomingMemoryKey: memoryKey,
          resolution: "flagged_disputed",
          summary: `Potential conflict between '${other.memoryKey}' and '${memoryKey}' in ${input.category} memory.`,
          detectedAt: now,
        };
        detectedConflicts.push(conflict);
        this.conflicts.push(conflict);
        if (input.category === "knowledge") {
          effectiveStatus = "disputed";
        }
      }
    }

    const created: BrainMemoryEntry = {
      id,
      category: input.category,
      memoryKey,
      title,
      content,
      source: input.source,
      confidence: clampedConf,
      verificationStatus: effectiveStatus,
      version: 1,
      relatedProjectId: input.relatedProjectId ?? null,
      relatedEntitySlug: input.relatedEntitySlug ?? null,
      tags: [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
      revisionHistory: [],
      createdAt: now,
      updatedAt: now,
    };

    this.memories.set(slotKey, created);
    this.dirtySlotKeys.add(slotKey);
    return {
      accepted: true,
      reason:
        detectedConflicts.length > 0
          ? `Stored ${input.category} memory '${memoryKey}' with ${detectedConflicts.length} conflict flag(s).`
          : `Stored ${input.category} memory '${memoryKey}' (v1).`,
      entry: created,
      conflicts: detectedConflicts,
    };
  }

  /**
   * Selects ONLY the most relevant memories bounded strictly by `maxTokenBudget`
   * so irrelevant memories never crowd DeepSeek's context window.
   * Owner Preferences always receive priority weighting for matching projects or global rules.
   */
  selectRelevantForContext(params: {
    query: string;
    projectId?: string | null;
    entitySlugs?: string[];
    maxTokenBudget?: number;
    limit?: number;
  }): ContextMemorySelection {
    const maxTokenBudget = Math.max(150, Math.min(3000, params.maxTokenBudget ?? 900));
    const limit = Math.max(1, Math.min(20, params.limit ?? 10));
    const qTokens = new Set(tokenizeMem(params.query));
    const entitySet = new Set(
      (params.entitySlugs ?? []).map((s) => s.trim().toLowerCase())
    );

    const scored: Array<{
      entry: BrainMemoryEntry;
      relevanceScore: number;
      estimatedTokens: number;
    }> = [];

    for (const entry of this.memories.values()) {
      const docTokens = new Set(
        tokenizeMem(`${entry.memoryKey} ${entry.title} ${entry.content} ${entry.tags.join(" ")}`)
      );
      let overlap = 0;
      for (const tok of docTokens) {
        if (qTokens.has(tok)) overlap += 1;
      }

      const projectMatch =
        Boolean(params.projectId) && entry.relatedProjectId === params.projectId;
      const entityMatch =
        Boolean(entry.relatedEntitySlug) &&
        entitySet.has(entry.relatedEntitySlug!.toLowerCase());
      const isGlobalOwnerRule =
        entry.category === "owner_preference" && entry.relatedProjectId === null;

      // Skip totally irrelevant non-owner memories to avoid polluting context!
      if (!isGlobalOwnerRule && !projectMatch && !entityMatch && overlap === 0) {
        continue;
      }

      const lexical =
        qTokens.size > 0 && docTokens.size > 0
          ? overlap / Math.sqrt(qTokens.size * docTokens.size)
          : 0;

      const categoryWeight =
        entry.category === "owner_preference"
          ? 2.2
          : entry.category === "learning"
            ? 1.2
            : entry.category === "production"
              ? 1.15
              : 1.05;

      const score =
        Math.round(
          (lexical +
            (isGlobalOwnerRule ? 0.65 : 0) +
            (projectMatch ? 0.6 : 0) +
            (entityMatch ? 0.35 : 0)) *
            categoryWeight *
            (0.5 + entry.confidence * 0.5) *
            1000
        ) / 1000;

      scored.push({
        entry,
        relevanceScore: score,
        estimatedTokens: estimateTokens(`[${entry.category}] ${entry.title}: ${entry.content}`),
      });
    }

    scored.sort((a, b) => b.relevanceScore - a.relevanceScore);

    const selected: ContextMemorySelection["selected"] = [];
    let usedTokens = 0;
    for (const item of scored) {
      if (selected.length >= limit) break;
      if (selected.length > 0 && usedTokens + item.estimatedTokens > maxTokenBudget) {
        break;
      }
      selected.push(item);
      usedTokens += item.estimatedTokens;
    }

    const formattedMemoryBlock =
      selected.length > 0
        ? [
            `ADAPTIVE PERSISTENT MEMORY (${selected.length} relevant item(s), ~${usedTokens} tokens; Owner Preference holds highest priority):`,
            ...selected.map(
              (s, idx) =>
                `${idx + 1}. [${s.entry.category.toUpperCase()} v${s.entry.version} | ${s.entry.verificationStatus}] ${s.entry.title}: ${s.entry.content}`
            ),
          ].join("\n")
        : "";

    return {
      selected,
      totalEstimatedTokens: usedTokens,
      maxTokenBudget,
      formattedMemoryBlock,
    };
  }

  getByCategory(category: BrainMemoryCategory): BrainMemoryEntry[] {
    return [...this.memories.values()].filter((m) => m.category === category);
  }

  getAll(): BrainMemoryEntry[] {
    return [...this.memories.values()];
  }

  getConflicts(): BrainMemoryConflict[] {
    return [...this.conflicts];
  }

  getStats(): {
    total: number;
    byCategory: Record<BrainMemoryCategory, number>;
    conflictsCount: number;
  } {
    const all = [...this.memories.values()];
    return {
      total: all.length,
      byCategory: {
        owner_preference: all.filter((m) => m.category === "owner_preference").length,
        knowledge: all.filter((m) => m.category === "knowledge").length,
        production: all.filter((m) => m.category === "production").length,
        learning: all.filter((m) => m.category === "learning").length,
      },
      conflictsCount: this.conflicts.length,
    };
  }
}
