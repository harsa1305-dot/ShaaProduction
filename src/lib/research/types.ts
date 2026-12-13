import { z } from "zod";
import type {
  InformationalContentSelection,
  InformationalResearchRecord,
} from "@/lib/creative/types";

export type ResearchSearchEngineId =
  | "searxng"
  | "wikipedia_id"
  | "wikipedia_en"
  | "bing_news_rss"
  | "openalex"
  | "duckduckgo_instant";

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  engine: ResearchSearchEngineId;
  upstreamEngines?: string[];
  domain: string;
  publishedDate?: string | null;
}

export interface WebSearchResponse {
  query: string;
  results: SearchResultItem[];
  enginesAttempted: ResearchSearchEngineId[];
  enginesSucceeded: ResearchSearchEngineId[];
  usedSearxng: boolean;
  warnings: string[];
  durationMs: number;
}

export interface ReadWebpageResult {
  ok: boolean;
  url: string;
  finalUrl: string;
  title: string;
  domain: string;
  contentType: string;
  publishedDate?: string | null;
  excerpt: string;
  text: string;
  wordCount: number;
  fetchedAt: string;
  error?: string | null;
}

export type AutonomousResearchPhase =
  | "decide"
  | "search"
  | "read"
  | "analyze"
  | "verify"
  | "expand"
  | "synthesize";

export interface AutonomousResearchStep {
  stepIndex: number;
  phase: AutonomousResearchPhase;
  toolName: "web_search" | "read_webpage" | "submit_research_report" | "decision";
  query?: string;
  url?: string;
  summary: string;
  resultsCount?: number;
  durationMs: number;
}

export interface VerifiedResearchFact {
  claim: string;
  confidence: "high" | "medium" | "low";
  supportingUrls: string[];
  verificationNote: string;
}

export interface AutonomousResearchSource {
  title: string;
  sourceUrl: string;
  publisher: string;
  publishedDate: string;
  accessedDate: string;
  summary: string;
  keyFacts: string[];
  verified: boolean;
  openedAndRead: boolean;
  engines: string[];
}

export interface AutonomousResearchOutput {
  researchPerformed: boolean;
  decisionReason: string;
  topic: string;
  language: "id" | "en";
  contentType: "entertainment" | "informational";
  searchBackendUsed: ResearchSearchEngineId[];
  usedSearxng: boolean;
  queriesExecuted: string[];
  pagesRead: Array<{
    url: string;
    title: string;
    domain: string;
    wordCount: number;
    ok: boolean;
    error?: string | null;
  }>;
  steps: AutonomousResearchStep[];
  executiveSummary: string;
  verifiedFacts: VerifiedResearchFact[];
  conflictingOrUncertainPoints: string[];
  sources: AutonomousResearchSource[];
  researchRecord: InformationalResearchRecord;
  iterationsUsed: number;
  totalDurationMs: number;
  llmUsage: {
    promptTokens: number;
    cachedPromptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
}

const nullableTrimmedString = (max: number) =>
  z.preprocess(
    (v) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max)),
    z.string()
  );

const safeHttpUrlArray = z.preprocess(
  (v) => {
    if (!Array.isArray(v)) return [];
    return v
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((s) => /^https?:\/\/\S+$/i.test(s))
      .slice(0, 10);
  },
  z.array(z.string())
);

const safeTrimmedStringArray = (maxItems: number, maxLen: number) =>
  z.preprocess(
    (v) => {
      if (!Array.isArray(v)) return [];
      return v
        .map((item) => (typeof item === "string" ? item.trim().slice(0, maxLen) : ""))
        .filter((s) => s.length >= 2)
        .slice(0, maxItems);
    },
    z.array(z.string())
  );

export const autonomousResearchSynthesisSchema = z.object({
  executiveSummary: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().slice(0, 3000) : ""),
    z.string().min(10)
  ),
  verifiedFacts: z.preprocess(
    (v) => (Array.isArray(v) ? v.slice(0, 20) : []),
    z.array(
      z.object({
        claim: z.preprocess(
          (v) => (typeof v === "string" ? v.trim().slice(0, 600) : ""),
          z.string().min(3)
        ),
        confidence: z.preprocess(
          (v) => (typeof v === "string" ? v.trim().toLowerCase() : "medium"),
          z.enum(["high", "medium", "low"]).catch("medium")
        ),
        supportingUrls: safeHttpUrlArray,
        verificationNote: nullableTrimmedString(500),
      })
    )
  ),
  conflictingOrUncertainPoints: safeTrimmedStringArray(10, 500),
  sources: z.preprocess(
    (v) => (Array.isArray(v) ? v.slice(0, 12) : []),
    z.array(
      z.object({
        title: nullableTrimmedString(260),
        sourceUrl: z.preprocess(
          (v) => (typeof v === "string" ? v.trim().slice(0, 700) : ""),
          z.string().refine((s) => /^https?:\/\/\S+$/i.test(s), "Invalid HTTP URL")
        ),
        publisher: nullableTrimmedString(140),
        publishedDate: nullableTrimmedString(60),
        summary: nullableTrimmedString(800),
        keyFacts: safeTrimmedStringArray(10, 350),
      })
    )
  ),
});

export interface AutonomousResearchInput {
  topic: string;
  ideaPrompt?: string;
  contentType: "entertainment" | "informational";
  language: "id" | "en";
  informationalSelection?: InformationalContentSelection | null;
  /** Optional explicit override; by default informational=true, entertainment=false. */
  forceResearch?: boolean;
  /** Hard execution bounds so loops never run forever. */
  maxIterations?: number;
  maxSearches?: number;
  maxPagesRead?: number;
  maxWallClockMs?: number;
}

export const autonomousResearchApiRequestSchema = z
  .object({
    projectId: z.string().uuid().optional(),
    topic: z.string().trim().min(3).max(300).optional(),
    ideaPrompt: z.string().trim().max(4000).optional(),
    contentType: z.enum(["entertainment", "informational"]).default("informational"),
    language: z.enum(["id", "en"]).default("id"),
    forceResearch: z.boolean().optional(),
    maxIterations: z.number().int().min(2).max(6).optional(),
    maxSearches: z.number().int().min(1).max(5).optional(),
    maxPagesRead: z.number().int().min(1).max(5).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.projectId || v.topic || v.ideaPrompt), {
    message: "Provide either projectId, topic, or ideaPrompt.",
  });
