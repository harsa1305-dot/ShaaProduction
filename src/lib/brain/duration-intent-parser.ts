import { splitDurationIntoDualProviderClips } from "@/lib/production/clip-planner";

export type ProductionOutputMode = "single_video" | "multi_video" | "series_episodes";

export type CreativeScaleProfile =
  | "micro_15s"
  | "short_30s"
  | "compact_60s"
  | "mid_180s"
  | "deep_300s"
  | "extended_long";

export interface ProviderClipCompatibilitySummary {
  dualProviderMinClipSeconds: 4;
  dualProviderMaxClipSeconds: 12;
  kiosapiComMaxClipSeconds: 15;
  needsMultiClipAssembly: boolean;
  estimatedClipCountPerVideo: number;
  outputCountInvariant: string;
}

export interface ProductionOutputIntent {
  outputMode: ProductionOutputMode;
  /** Strictly defaults to 1 unless the owner explicitly requested multiple videos or episodes. */
  requestedVideoCount: number;
  /** Target duration per individual final video (or per episode for series). */
  requestedDurationSeconds: number;
  /** Strictly 1 for standalone videos; > 1 ONLY when explicit series/multi-episode intent is present. */
  requestedEpisodeCount: number;
  /** Target duration per episode. */
  requestedEpisodeDurationSeconds: number;
  /** Total cumulative runtime across all requested final videos/episodes. */
  targetTotalDurationSeconds: number;
  explicitQuantityRequested: boolean;
  explicitSeriesRequested: boolean;
  explicitDurationParsedSeconds: number | null;
  /** Optional scene count hint if owner mentioned scenes (NEVER treated as final video count!). */
  requestedSceneCountHint: number | null;
  creativeScaleProfile: CreativeScaleProfile;
  creativeScaleGuidance: string;
  /** Story-driven dynamic scene count range for one final video of `requestedDurationSeconds`. */
  recommendedSceneRange: readonly [number, number];
  providerCompatibility: ProviderClipCompatibilitySummary;
  ambiguityNotes: string[];
}

export interface ParseProductionIntentInput {
  ideaPrompt?: string | null;
  title?: string | null;
  targetDurationSeconds?: number | null;
  targetEpisodes?: number | null;
  seriesId?: string | null;
  contentType?: "entertainment" | "informational";
}

const MIN_FINAL_DURATION_SEC = 12;
const MAX_FINAL_DURATION_SEC = 900;

function clampDurationSec(sec: number): number {
  if (!Number.isFinite(sec) || sec <= 0) return 30;
  return Math.max(MIN_FINAL_DURATION_SEC, Math.min(MAX_FINAL_DURATION_SEC, Math.round(sec)));
}

/**
 * Parses an explicit duration phrase from Indonesian or English owner text
 * (e.g. "15 detik", "30s", "1 menit", "3 menit", "1 menit 30 detik", "2m30s", "5 minutes").
 * Carefully ignores video counts ("3 video"), episode counts ("5 episode"), and scene counts ("8 adegan").
 */
export function parseDurationTextToSeconds(text: string): number | null {
  const raw = text.trim();
  if (!raw) return null;

  // Compound minute + second patterns: "1 menit 30 detik", "2 min 15 sec", "1m30s"
  const compoundMatch = raw.match(
    /\b(\d{1,2})\s*(?:menit|mnt|minutes?|mins?|m)\s*(?:dan\s+)?(\d{1,2})\s*(?:detik|dtk|seconds?|secs?|s)\b/i
  );
  if (compoundMatch) {
    const mins = Number(compoundMatch[1]);
    const secs = Number(compoundMatch[2]);
    if (Number.isFinite(mins) && Number.isFinite(secs) && (mins > 0 || secs > 0)) {
      return mins * 60 + secs;
    }
  }

  // Minutes patterns: "3 menit", "5 minutes", "1.5 menit", "3-minute"
  const minMatch = raw.match(
    /\b(\d{1,2}(?:[.,]\d{1,2})?)\s*[-]?\s*(?:menit|mnt|minutes?|mins?)\b/i
  );
  if (minMatch) {
    const val = Number(minMatch[1]!.replace(",", "."));
    if (Number.isFinite(val) && val > 0 && val <= 15) {
      return Math.round(val * 60);
    }
  }

  // Seconds patterns: "30 detik", "60 sec", "15s", "45-second"
  const secMatch = raw.match(
    /\b(\d{1,3})\s*[-]?\s*(?:detik|dtk|seconds?|secs?|s)\b/i
  );
  if (secMatch) {
    const val = Number(secMatch[1]);
    if (Number.isFinite(val) && val >= 4 && val <= 900) {
      return Math.round(val);
    }
  }

  return null;
}

function parseExplicitSeriesEpisodeCount(text: string): number | null {
  // e.g. "serial 5 episode", "5 episodes", "3 ep", "seri 4 eps"
  const epMatch = text.match(
    /\b(\d{1,2})\s*(?:episode|episodes|eps?|bagian\s+serial|part\s+serial)\b/i
  );
  if (epMatch) {
    const count = Number(epMatch[1]);
    if (Number.isFinite(count) && count >= 2 && count <= 50) {
      return count;
    }
  }
  const seriesNumMatch = text.match(
    /\b(?:serial|series)\s+(?:sebanyak\s+|of\s+|dengan\s+)?(\d{1,2})\s*(?:episode|episodes|eps?)?\b/i
  );
  if (seriesNumMatch) {
    const count = Number(seriesNumMatch[1]);
    if (Number.isFinite(count) && count >= 2 && count <= 50) {
      return count;
    }
  }
  return null;
}

function parseExplicitMultiVideoCount(text: string): number | null {
  // e.g. "buat 3 video", "3 videos", "2 video terpisah", "create 4 short videos"
  const multiMatch = text.match(
    /\b(\d{1,2})\s*(?:buah\s+|final\s+|short\s+|anime\s+|separate\s+|terpisah\s+)?(?:video|videos|shorts?)\b/i
  );
  if (multiMatch) {
    const count = Number(multiMatch[1]);
    if (Number.isFinite(count) && count >= 2 && count <= 20) {
      return count;
    }
  }
  return null;
}

function parseExplicitSceneCountHint(text: string): number | null {
  const sceneMatch = text.match(
    /\b(\d{1,2})\s*(?:adegan|scene|scenes|shot|shots|klip|clips?)\b/i
  );
  if (sceneMatch) {
    const count = Number(sceneMatch[1]);
    if (Number.isFinite(count) && count >= 1 && count <= 90) {
      return count;
    }
  }
  return null;
}

function resolveCreativeScaleProfile(
  durationSeconds: number,
  contentType: "entertainment" | "informational"
): {
  profile: CreativeScaleProfile;
  guidance: string;
  recommendedSceneRange: readonly [number, number];
} {
  if (durationSeconds <= 20) {
    return {
      profile: "micro_15s",
      recommendedSceneRange: [2, 3] as const,
      guidance:
        contentType === "entertainment"
          ? "MICRO-SCALE (<=20s): Design ONE razor-sharp emotional/comedic/dramatic beat or single crisp reveal from scratch. Zero long setup, zero rushed multi-chapter plot — let one clear visual action and punchy payoff shine."
          : "MICRO-SCALE (<=20s): Deliver ONE crystal-clear insight or surprising fact with immediate visual clarity and one clean takeaway — never cram a multi-part lecture.",
    };
  }
  if (durationSeconds <= 42) {
    return {
      profile: "short_30s",
      recommendedSceneRange: [3, 5] as const,
      guidance:
        contentType === "entertainment"
          ? "SHORT-SCALE (~30s): Design a compact, self-contained anime story beat (fast vivid situation -> focused tension/character interaction -> clean memorable resonance/payoff). Let the genre decide whether it needs twist, humor, quiet warmth, or punch — NEVER force a bloated 5-act movie arc and chop it."
          : "SHORT-SCALE (~30s): Present 1–2 tightly linked core facts with crisp visual storytelling, strong causal flow, and natural breathing space — zero filler greetings.",
    };
  }
  if (durationSeconds <= 95) {
    return {
      profile: "compact_60s",
      recommendedSceneRange: [5, 9] as const,
      guidance:
        contentType === "entertainment"
          ? "COMPACT-SCALE (~60s): Build a richer single-episode anime arc with lived-in atmosphere, meaningful character dynamics/reactions, escalating momentum, and a deeply earned conclusion tailored to the genre."
          : "COMPACT-SCALE (~60s): Unfold 2–4 structured causal steps or contrasts with grounded visual evidence, expressive character presentation, and a sharp synthesis.",
    };
  }
  if (durationSeconds <= 220) {
    return {
      profile: "mid_180s",
      recommendedSceneRange: [12, 22] as const,
      guidance:
        contentType === "entertainment"
          ? "MID-FORM (~3m): Develop immersive world atmosphere, layered character motivations, unhurried emotional beats (including silent/visual-only moments when effective), and a complete dramatic progression inside ONE cohesive final video."
          : "MID-FORM (~3m): Build a deep multi-beat documentary/explainer narrative with historical/scientific context, concrete examples, visual variety, and thoughtful synthesis inside ONE cohesive final video.",
    };
  }
  if (durationSeconds <= 400) {
    return {
      profile: "deep_300s",
      recommendedSceneRange: [20, 36] as const,
      guidance:
        contentType === "entertainment"
          ? "DEEP-FORM (~5m): Craft a full mini-episode anime story with rich character interplay, environmental storytelling, tonal modulation, quiet reflective beats, and a fully realized climax/resolution inside ONE cohesive final video."
          : "DEEP-FORM (~5m): Deliver an authoritative, cinema-grade anime documentary/explainer with clear thematic chapters, verified facts vs analysis, and compelling visual transitions inside ONE cohesive final video.",
    };
  }
  return {
    profile: "extended_long",
    recommendedSceneRange: [36, 75] as const,
    guidance:
      "EXTENDED LONG-FORM (>6m): Architect distinct narrative movements with varied pacing, visual breathing room, dynamic cinematography, and strong thematic cohesion inside ONE complete final video — never pad with repetition.",
  };
}

/**
 * Authoritative Production Quantity & Duration Intent Parser for SHAA AI Brain.
 *
 * Core invariants enforced:
 *   1. STRICT DEFAULT = 1 final video (`requestedVideoCount = 1`, `outputMode = "single_video"`).
 *   2. NEVER treats scene count (e.g. "8 adegan") as final video count.
 *   3. NEVER treats total duration (e.g. "3 menit") as per-scene duration or 3×60s separate videos.
 *   4. NEVER auto-converts a single long story into a multi-episode series unless owner explicitly asks.
 *   5. Provider clip limits (4–12s dual-provider) ONLY partition internal clips assembled into ONE final video.
 */
export function parseProductionDurationAndQuantityIntent(
  input: ParseProductionIntentInput
): ProductionOutputIntent {
  const combinedText = `${input.title ?? ""} ${input.ideaPrompt ?? ""}`.trim();
  const contentType = input.contentType ?? "entertainment";
  const ambiguityNotes: string[] = [];

  const parsedPromptDuration = parseDurationTextToSeconds(combinedText);
  const explicitTargetDuration =
    typeof input.targetDurationSeconds === "number" &&
    Number.isFinite(input.targetDurationSeconds) &&
    input.targetDurationSeconds > 0
      ? clampDurationSec(input.targetDurationSeconds)
      : null;

  // UI targetDurationSeconds is authoritative when set; fall back to parsed prompt duration, else 30s
  const resolvedDurationSeconds =
    explicitTargetDuration ??
    (parsedPromptDuration !== null ? clampDurationSec(parsedPromptDuration) : 30);

  if (
    explicitTargetDuration !== null &&
    parsedPromptDuration !== null &&
    Math.abs(explicitTargetDuration - clampDurationSec(parsedPromptDuration)) >= 5
  ) {
    ambiguityNotes.push(
      `UI targetDurationSeconds (${explicitTargetDuration}s) differs from duration mentioned in prompt (${parsedPromptDuration}s); honoring project targetDurationSeconds (${explicitTargetDuration}s) for single-source consistency.`
    );
  }

  const promptSeriesEpisodes = parseExplicitSeriesEpisodeCount(combinedText);
  const promptMultiVideos = parseExplicitMultiVideoCount(combinedText);
  const requestedSceneCountHint = parseExplicitSceneCountHint(combinedText);

  const explicitTargetEpisodes =
    typeof input.targetEpisodes === "number" &&
    Number.isFinite(input.targetEpisodes) &&
    input.targetEpisodes > 1
      ? Math.min(50, Math.round(input.targetEpisodes))
      : null;

  let outputMode: ProductionOutputMode = "single_video";
  let requestedVideoCount = 1;
  let requestedEpisodeCount = 1;
  let explicitQuantityRequested = false;
  let explicitSeriesRequested = false;

  if (explicitTargetEpisodes !== null || promptSeriesEpisodes !== null) {
    outputMode = "series_episodes";
    requestedEpisodeCount = explicitTargetEpisodes ?? promptSeriesEpisodes ?? 2;
    requestedVideoCount = requestedEpisodeCount;
    explicitSeriesRequested = true;
    explicitQuantityRequested = true;
  } else if (promptMultiVideos !== null) {
    outputMode = "multi_video";
    requestedVideoCount = promptMultiVideos;
    requestedEpisodeCount = 1;
    explicitQuantityRequested = true;
  } else {
    // STRICT DEFAULT: exactly ONE final video!
    outputMode = "single_video";
    requestedVideoCount = 1;
    requestedEpisodeCount = 1;
  }

  const requestedEpisodeDurationSeconds = resolvedDurationSeconds;
  const targetTotalDurationSeconds =
    outputMode === "single_video"
      ? resolvedDurationSeconds
      : requestedVideoCount * resolvedDurationSeconds;

  const scale = resolveCreativeScaleProfile(resolvedDurationSeconds, contentType);
  const preferredClipSec =
    resolvedDurationSeconds <= 45 ? 6 : resolvedDurationSeconds <= 120 ? 8 : 10;
  const clipPlan = splitDurationIntoDualProviderClips(resolvedDurationSeconds, preferredClipSec);

  const providerCompatibility: ProviderClipCompatibilitySummary = {
    dualProviderMinClipSeconds: 4,
    dualProviderMaxClipSeconds: 12,
    kiosapiComMaxClipSeconds: 15,
    needsMultiClipAssembly: resolvedDurationSeconds > 12,
    estimatedClipCountPerVideo: clipPlan.length,
    outputCountInvariant:
      `Provider clip limits (4–12s dual-provider) ONLY control internal scene clip segments (${clipPlan.length} clips assembled via FFmpeg into 1 final ${resolvedDurationSeconds}s video) — NEVER multiply final video output count.`,
  };

  if (requestedSceneCountHint !== null) {
    ambiguityNotes.push(
      `Prompt mentions ${requestedSceneCountHint} scene(s)/clip(s); treated strictly as internal scenes inside ${requestedVideoCount} final video(s), NEVER as ${requestedSceneCountHint} separate videos.`
    );
  }

  return {
    outputMode,
    requestedVideoCount,
    requestedDurationSeconds: resolvedDurationSeconds,
    requestedEpisodeCount,
    requestedEpisodeDurationSeconds,
    targetTotalDurationSeconds,
    explicitQuantityRequested,
    explicitSeriesRequested,
    explicitDurationParsedSeconds: parsedPromptDuration,
    requestedSceneCountHint,
    creativeScaleProfile: scale.profile,
    creativeScaleGuidance: scale.guidance,
    recommendedSceneRange: scale.recommendedSceneRange,
    providerCompatibility,
    ambiguityNotes,
  };
}

export interface ReconcileSceneDurationsResult<T extends { durationSeconds: number }> {
  scenes: T[];
  targetDurationSeconds: number;
  totalDurationSeconds: number;
  deltaSeconds: number;
  matchedExactly: boolean;
  warning: string | null;
}

/**
 * Reconciles scene durations across ALL scenes (not just the last scene!) so the sum
 * matches `targetDurationSeconds` while keeping every scene strictly inside `[minClip, maxClip]`.
 *
 * When a scene list's mathematical min/max envelope (`[count*minClip, count*maxClip]`)
 * contains `targetDurationSeconds`, guarantees `deltaSeconds === 0` (`matchedExactly: true`).
 * When impossible without changing scene count, distributes as closely as possible and emits
 * an explicit `warning` instead of silently letting duration drift unnoticed.
 */
export function reconcileSceneDurationsToTarget<T extends { durationSeconds: number }>(
  scenes: ReadonlyArray<T>,
  targetDurationSeconds: number,
  options?: { minClipSeconds?: number; maxClipSeconds?: number }
): ReconcileSceneDurationsResult<T> {
  const minClip = Math.max(4, Math.round(options?.minClipSeconds ?? 4));
  const maxClip = Math.max(minClip, Math.min(12, Math.round(options?.maxClipSeconds ?? 12)));
  const target = Math.max(minClip, Math.round(targetDurationSeconds));

  if (scenes.length === 0) {
    return {
      scenes: [],
      targetDurationSeconds: target,
      totalDurationSeconds: 0,
      deltaSeconds: -target,
      matchedExactly: false,
      warning: "No scenes provided to reconcile against target duration.",
    };
  }

  const adjusted: T[] = scenes.map((s) => ({
    ...s,
    durationSeconds: Math.max(minClip, Math.min(maxClip, Math.round(s.durationSeconds))),
  }));

  let total = adjusted.reduce((acc, s) => acc + s.durationSeconds, 0);
  let delta = target - total;

  // Spread adjustment smoothly across scenes (back-to-front on growth, longest-first on shrink)
  // so no single scene gets crushed or inflated artificially.
  let guard = 0;
  while (delta !== 0 && guard < 1000) {
    guard += 1;
    let moved = false;
    if (delta > 0) {
      // Pick the scene with smallest duration < maxClip (prefer later scenes on tie)
      let bestIdx = -1;
      for (let i = adjusted.length - 1; i >= 0; i -= 1) {
        if (adjusted[i]!.durationSeconds < maxClip) {
          if (bestIdx === -1 || adjusted[i]!.durationSeconds < adjusted[bestIdx]!.durationSeconds) {
            bestIdx = i;
          }
        }
      }
      if (bestIdx !== -1) {
        adjusted[bestIdx]!.durationSeconds += 1;
        total += 1;
        delta -= 1;
        moved = true;
      }
    } else {
      // delta < 0: pick the scene with largest duration > minClip (prefer later scenes on tie)
      let bestIdx = -1;
      for (let i = adjusted.length - 1; i >= 0; i -= 1) {
        if (adjusted[i]!.durationSeconds > minClip) {
          if (bestIdx === -1 || adjusted[i]!.durationSeconds > adjusted[bestIdx]!.durationSeconds) {
            bestIdx = i;
          }
        }
      }
      if (bestIdx !== -1) {
        adjusted[bestIdx]!.durationSeconds -= 1;
        total -= 1;
        delta += 1;
        moved = true;
      }
    }
    if (!moved) break;
  }

  const warning =
    delta === 0
      ? null
      : `Scene count (${adjusted.length}) with per-clip bounds [${minClip}..${maxClip}s] can only cover ${adjusted.length * minClip}..${adjusted.length * maxClip}s; resulting total=${total}s vs target=${target}s (delta=${total - target}s).`;

  return {
    scenes: adjusted,
    targetDurationSeconds: target,
    totalDurationSeconds: total,
    deltaSeconds: total - target,
    matchedExactly: delta === 0,
    warning,
  };
}
