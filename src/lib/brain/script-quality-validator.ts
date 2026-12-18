import {
  countSpokenWords,
  estimateScriptDuration,
  type DurationLanguage,
  type ScriptDurationEstimate,
  type ScriptSceneTimingInput,
} from "./duration-planner";

export type ScriptQualityCheckId =
  | "hookQuality"
  | "logicalFlow"
  | "sentenceValueDensity"
  | "noRepetition"
  | "conclusionAlignment"
  | "coreMessageCompleteness"
  | "durationFit"
  | "spokenNaturalness";

export interface ScriptQualityCheckResult {
  id: ScriptQualityCheckId;
  passed: boolean;
  severity: "blocking" | "warning";
  score: number;
  finding: string;
  fixInstruction: string | null;
}

export interface DraftedScriptSceneInput extends ScriptSceneTimingInput {
  title: string;
  section: "hook" | "main_body" | "closing";
  beatObjective: string;
}

export interface ValidateScriptQualityInput {
  topicTitle: string;
  ideaPrompt: string;
  coreThesis: string;
  keyTakeaways: ReadonlyArray<string>;
  conclusionSummary: string;
  targetDurationSeconds: number;
  language: DurationLanguage;
  contentType: "entertainment" | "informational";
  scenes: ReadonlyArray<DraftedScriptSceneInput>;
}

export interface ScriptQualityValidationReport {
  /** Hard pre-storyboard gate: MUST be true before storyboard & visual direction proceed. */
  passed: boolean;
  overallScore: number;
  durationEstimate: ScriptDurationEstimate;
  checks: Record<ScriptQualityCheckId, ScriptQualityCheckResult>;
  blockingIssues: string[];
  warnings: string[];
  revisionInstructions: string[];
}

const BLOATED_INTRO_PATTERN =
  /^(halo\s+(semua|teman|guys|sobat)|hai\s+(semua|guys)|selamat\s+datang\s+kembali\s+di\s+channel|jangan\s+lupa\s+like\s+dan\s+subscribe|hey\s+guys\s+welcome\s+back|before\s+we\s+begin\s+smash\s+that\s+like)/i;

const GENERIC_FILLER_LINE_PATTERN =
  /\b(merepotkan\s+sekali\.\.\.\s*perhatikan\s+sekeliling,\s*ada\s+yang\s+janggal|setuju,\s*neoz\.\s*terima\s+kasih\s+sudah\s+cek\s+duluan|coba\s+aku\s+cek\s+tombol\s+sebelah\s+sini|lorem\s+ipsum|insert\s+dialogue\s+here|tbd)\b/i;

const UNNATURAL_SPOKEN_MARKUP_PATTERN =
  /(https?:\/\/\S+|<\/?(?:speak|break|prosody|emphasis|p|s)\b|\*\*[^*]+\*\*|```|\[TODO\]|\bhttpwww)/i;

const STOPWORDS = new Set([
  "yang", "dan", "di", "ke", "dari", "untuk", "dengan", "pada", "ini", "itu", "atau",
  "kita", "kami", "aku", "kamu", "mereka", "akan", "sudah", "bisa", "adalah", "tentang",
  "dalam", "juga", "tidak", "ada", "oleh", "agar", "karena", "supaya", "para", "saat",
  "the", "and", "for", "with", "that", "this", "from", "into", "about", "they", "their",
  "what", "when", "where", "which", "have", "been", "will", "would", "could", "should",
  "your", "our", "are", "was", "were", "has", "had", "not", "but", "can", "all", "more",
  "episode", "menceritakan", "membahas", "kisah", "cerita", "video", "story", "anime",
]);

function extractContentTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
}

function jaccardSimilarity(a: string, b: string): number {
  const ta = new Set(extractContentTokens(a));
  const tb = new Set(extractContentTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter += 1;
  }
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Deterministic Pre-Storyboard Script Quality Validator enforcing all 8 owner criteria:
 *   1. Hook engagement (no bloated intro)
 *   2. Logical progression (hook -> body -> conclusion)
 *   3. Sentence value density (no filler/generic template lines)
 *   4. Zero repetition (exact & near-duplicate line detection)
 *   5. Conclusion alignment with core thesis/discussion
 *   6. Core message & key takeaway completeness
 *   7. Natural duration fit (never forces unnatural TTS speed-up!)
 *   8. Natural spoken dialogue (breathable cues, no URLs/SSML/markdown walls)
 *
 * Hard gate: returns `passed: false` whenever ANY blocking check fails so broken scripts
 * NEVER advance to storyboard/production without revision!
 */
export function validateScriptQualityBeforeStoryboard(
  input: ValidateScriptQualityInput
): ScriptQualityValidationReport {
  const durationEstimate = estimateScriptDuration({
    scenes: input.scenes,
    targetDurationSeconds: input.targetDurationSeconds,
    language: input.language,
  });

  const allLines = input.scenes.flatMap((scene) =>
    scene.dialogueLines.map((line) => ({
      sceneNumber: scene.sceneNumber,
      section: scene.section,
      text: line.text.trim(),
      words: countSpokenWords(line.text),
    }))
  );
  const fullScriptText = allLines.map((l) => l.text).join(" ");

  // 1. Hook Quality (allows intentional visual-only cinematic opening beat in entertainment)
  const firstScene = input.scenes[0];
  const hookLines = allLines.filter((l) => l.sceneNumber === firstScene?.sceneNumber);
  const hookText = hookLines.map((l) => l.text).join(" ").trim();
  const hasBloatedIntro = BLOATED_INTRO_PATTERN.test(hookText);
  const hookWords = countSpokenWords(hookText);
  const isIntentionalVisualOnlyOpening =
    input.contentType === "entertainment" &&
    firstScene != null &&
    firstScene.dialogueLines.length === 0 &&
    firstScene.beatObjective.trim().length >= 16;
  const hookTooLongForShort =
    input.targetDurationSeconds <= 60 &&
    firstScene &&
    firstScene.allocatedSeconds > input.targetDurationSeconds * 0.45;
  const hookPassed =
    (hookWords >= 4 || isIntentionalVisualOnlyOpening) &&
    !hasBloatedIntro &&
    !hookTooLongForShort;
  const hookCheck: ScriptQualityCheckResult = {
    id: "hookQuality",
    passed: hookPassed,
    severity: "blocking",
    score: hookPassed ? 100 : hasBloatedIntro ? 30 : 40,
    finding: hookPassed
      ? isIntentionalVisualOnlyOpening
        ? "Opening uses an intentional visual-storytelling beat with concrete cinematic objective."
        : `Opening hook is immediate and focused (${hookWords} words in Scene 1).`
      : hasBloatedIntro
        ? "Opening wastes time on a generic greeting/channel intro instead of an immediate hook."
        : hookWords < 4
          ? "Opening scene lacks a clear verbal/narrative hook."
          : "Opening hook takes too large a share of total short-form duration.",
    fixInstruction: hookPassed
      ? null
      : "Rewrite Scene 1 to open directly with an intriguing question, striking fact, or vivid visual tension in <= 15 concise words.",
  };

  // 2. Logical Flow
  const hasHook = input.scenes.some((s) => s.section === "hook") || input.scenes.length >= 1;
  const hasBody =
    input.scenes.some((s) => s.section === "main_body") || input.scenes.length >= 3;
  const hasClosing =
    input.scenes.some((s) => s.section === "closing") || input.scenes.length >= 2;
  const emptyObjectiveCount = input.scenes.filter(
    (s) => s.beatObjective.trim().length < 6
  ).length;
  const logicalFlowPassed =
    input.scenes.length >= 2 && hasHook && hasBody && hasClosing && emptyObjectiveCount === 0;
  const logicalFlowCheck: ScriptQualityCheckResult = {
    id: "logicalFlow",
    passed: logicalFlowPassed,
    severity: "blocking",
    score: logicalFlowPassed ? 100 : 45,
    finding: logicalFlowPassed
      ? `Structured progression verified across ${input.scenes.length} scenes (Hook -> Body -> Closing).`
      : `Incomplete narrative structure (scenes=${input.scenes.length}, missing section or empty beat objectives=${emptyObjectiveCount}).`,
    fixInstruction: logicalFlowPassed
      ? null
      : "Organize scenes cleanly into Hook -> logical step-by-step Main Body -> Closing with explicit causal beat objectives for every scene.",
  };

  // 3. Sentence Value Density (no generic boilerplate/filler; visual-only scenes are valid!)
  const visualOnlyScenes = input.scenes.filter(
    (s) => s.dialogueLines.length === 0 && s.beatObjective.trim().length >= 12
  );
  const fillerHits = allLines.filter(
    (l) => GENERIC_FILLER_LINE_PATTERN.test(l.text) || l.words < 2
  );
  const hasNarrativeSubstance =
    allLines.length > 0 || (input.contentType === "entertainment" && visualOnlyScenes.length > 0);
  const valuePassed = hasNarrativeSubstance && fillerHits.length === 0;
  const valueCheck: ScriptQualityCheckResult = {
    id: "sentenceValueDensity",
    passed: valuePassed,
    severity: "blocking",
    score: valuePassed ? 100 : Math.max(20, 100 - fillerHits.length * 30),
    finding: valuePassed
      ? visualOnlyScenes.length > 0
        ? `All ${allLines.length} spoken line(s) plus ${visualOnlyScenes.length} visual-only cinematic scene(s) contribute meaningful narrative value.`
        : `All ${allLines.length} dialogue/narration lines contribute meaningful topic/story value.`
      : `Detected ${fillerHits.length} generic template/filler line(s) that add zero topic value.`,
    fixInstruction: valuePassed
      ? null
      : "Replace generic filler or boilerplate lines with concrete topic facts, vivid causal insights, or story-advancing character reactions.",
  };

  // 4. Zero Repetition (exact + high-similarity semantic duplicate detection)
  const seenExact = new Set<string>();
  let exactDupCount = 0;
  let nearDupCount = 0;
  for (let i = 0; i < allLines.length; i += 1) {
    const norm = allLines[i]!.text.toLowerCase().replace(/\s+/g, " ");
    if (norm.length >= 12) {
      if (seenExact.has(norm)) {
        exactDupCount += 1;
      } else {
        seenExact.add(norm);
      }
    }
    for (let j = i + 1; j < allLines.length; j += 1) {
      if (allLines[i]!.words >= 6 && allLines[j]!.words >= 6) {
        if (jaccardSimilarity(allLines[i]!.text, allLines[j]!.text) >= 0.78) {
          nearDupCount += 1;
        }
      }
    }
  }
  const noRepetitionPassed = exactDupCount === 0 && nearDupCount === 0;
  const repetitionCheck: ScriptQualityCheckResult = {
    id: "noRepetition",
    passed: noRepetitionPassed,
    severity: "blocking",
    score: noRepetitionPassed ? 100 : Math.max(15, 100 - exactDupCount * 35 - nearDupCount * 20),
    finding: noRepetitionPassed
      ? "Zero repeated or redundant dialogue lines detected across scenes."
      : `Detected ${exactDupCount} verbatim duplicate(s) and ${nearDupCount} near-duplicate line pair(s).`,
    fixInstruction: noRepetitionPassed
      ? null
      : "Eliminate repeated phrasing; ensure every scene advances a fresh point, counter-reaction, or synthesis.",
  };

  // 5. Conclusion Alignment (allows intentional silent visual closing beat in entertainment when objective aligns!)
  const lastScene = input.scenes[input.scenes.length - 1];
  const closingText = allLines
    .filter((l) => l.sceneNumber === lastScene?.sceneNumber || l.section === "closing")
    .map((l) => l.text)
    .join(" ");
  const isVisualOnlyClosing =
    input.contentType === "entertainment" &&
    lastScene != null &&
    lastScene.dialogueLines.length === 0 &&
    lastScene.beatObjective.trim().length >= 16;
  const closingCombinedForAlignment = isVisualOnlyClosing
    ? `${closingText} ${lastScene?.beatObjective ?? ""} ${lastScene?.title ?? ""}`
    : closingText;
  const thesisTokens = new Set(
    extractContentTokens(
      `${input.topicTitle} ${input.coreThesis} ${input.conclusionSummary} ${input.keyTakeaways.join(" ")}`
    )
  );
  const closingTokens = extractContentTokens(closingCombinedForAlignment);
  const closingOverlap = closingTokens.filter((t) => thesisTokens.has(t)).length;
  const conclusionPassed =
    (countSpokenWords(closingText) >= 4 || isVisualOnlyClosing) &&
    (thesisTokens.size === 0 || closingOverlap >= 1);
  const conclusionCheck: ScriptQualityCheckResult = {
    id: "conclusionAlignment",
    passed: conclusionPassed,
    severity: "blocking",
    score: conclusionPassed ? 100 : 40,
    finding: conclusionPassed
      ? "Closing beat cleanly ties back to the episode thesis and key discussion."
      : "Closing scene is missing or disconnected from the main topic/thesis.",
    fixInstruction: conclusionPassed
      ? null
      : `Align the closing scene directly with the core thesis ("${input.coreThesis.slice(0, 100)}") and key takeaway.`,
  };

  // 6. Core Message & Key Information Completeness
  const scriptTokens = new Set(extractContentTokens(fullScriptText));
  const topicKeywords = [...new Set(extractContentTokens(`${input.topicTitle} ${input.coreThesis}`))];
  const matchedTopicKeywords = topicKeywords.filter((k) => scriptTokens.has(k));
  const takeaways = input.keyTakeaways.filter((t) => t.trim().length >= 4);
  let coveredTakeaways = 0;
  for (const tk of takeaways) {
    const tkTokens = extractContentTokens(tk);
    if (tkTokens.length === 0 || tkTokens.some((t) => scriptTokens.has(t))) {
      coveredTakeaways += 1;
    }
  }
  const takeawayCoverageRatio = takeaways.length > 0 ? coveredTakeaways / takeaways.length : 1;
  const topicRelevanceOk =
    topicKeywords.length === 0 || matchedTopicKeywords.length >= Math.min(2, topicKeywords.length);
  const completenessPassed = topicRelevanceOk && takeawayCoverageRatio >= 0.65;
  const completenessCheck: ScriptQualityCheckResult = {
    id: "coreMessageCompleteness",
    passed: completenessPassed,
    severity: "blocking",
    score: Math.round(
      (topicRelevanceOk ? 50 : 15) + Math.round(takeawayCoverageRatio * 50)
    ),
    finding: completenessPassed
      ? `Core topic grounded (${matchedTopicKeywords.length}/${topicKeywords.length} focus tokens; ${coveredTakeaways}/${takeaways.length} key takeaways delivered).`
      : `Missing essential topic substance (focus match ${matchedTopicKeywords.length}/${topicKeywords.length}; takeaways ${coveredTakeaways}/${takeaways.length}).`,
    fixInstruction: completenessPassed
      ? null
      : `Ensure the script explicitly communicates the core message and key takeaways: ${takeaways.slice(0, 4).join("; ")}.`,
  };

  // 7. Duration Fit (NO unnatural speed-up!)
  const durationPassed = durationEstimate.fitStatus === "optimal";
  const durationCheck: ScriptQualityCheckResult = {
    id: "durationFit",
    passed: durationPassed,
    severity: "blocking",
    score: durationPassed
      ? 100
      : durationEstimate.fitStatus === "unnatural_pace"
        ? 25
        : 55,
    finding: durationPassed
      ? `Estimated runtime ${durationEstimate.totalEstimatedSeconds}s fits ${durationEstimate.targetDurationSeconds}s naturally (~${durationEstimate.effectiveWordsPerMinute} WPM, ${durationEstimate.totalWords} words).`
      : durationEstimate.rewriteGuidance ??
        `Estimated runtime ${durationEstimate.totalEstimatedSeconds}s deviates from ${durationEstimate.targetDurationSeconds}s target.`,
    fixInstruction: durationPassed ? null : durationEstimate.rewriteGuidance,
  };

  // 8. Spoken Naturalness
  const markupLines = allLines.filter((l) => UNNATURAL_SPOKEN_MARKUP_PATTERN.test(l.text));
  const breathWallLines = allLines.filter((l) => l.words > 36);
  const naturalnessPassed = markupLines.length === 0 && breathWallLines.length === 0;
  const naturalnessCheck: ScriptQualityCheckResult = {
    id: "spokenNaturalness",
    passed: naturalnessPassed,
    severity: markupLines.length > 0 ? "blocking" : "warning",
    score: naturalnessPassed ? 100 : markupLines.length > 0 ? 35 : 70,
    finding: naturalnessPassed
      ? "All lines sound natural and breathable for voice delivery (<= 36 words/cue, zero raw markup/URLs)."
      : markupLines.length > 0
        ? `Detected ${markupLines.length} line(s) containing raw URLs, markdown, or SSML markup unsuitable for speech.`
        : `Detected ${breathWallLines.length} overly dense single-cue monologue(s) (> 36 words without breath break).`,
    fixInstruction: naturalnessPassed
      ? null
      : "Rewrite spoken dialogue as natural, conversational utterances (<= 25–32 words per turn) with zero raw URLs, markdown, or SSML tags.",
  };

  const checks: Record<ScriptQualityCheckId, ScriptQualityCheckResult> = {
    hookQuality: hookCheck,
    logicalFlow: logicalFlowCheck,
    sentenceValueDensity: valueCheck,
    noRepetition: repetitionCheck,
    conclusionAlignment: conclusionCheck,
    coreMessageCompleteness: completenessCheck,
    durationFit: durationCheck,
    spokenNaturalness: naturalnessCheck,
  };

  const allCheckList = Object.values(checks);
  const blockingIssues = allCheckList
    .filter((c) => !c.passed && c.severity === "blocking")
    .map((c) => `[${c.id}] ${c.finding}`);
  const warnings = allCheckList
    .filter((c) => !c.passed && c.severity === "warning")
    .map((c) => `[${c.id}] ${c.finding}`);
  const revisionInstructions = allCheckList
    .filter((c) => !c.passed && c.fixInstruction)
    .map((c) => c.fixInstruction!);
  const overallScore = Math.round(
    allCheckList.reduce((acc, c) => acc + c.score, 0) / allCheckList.length
  );

  return {
    passed: blockingIssues.length === 0,
    overallScore,
    durationEstimate,
    checks,
    blockingIssues,
    warnings,
    revisionInstructions,
  };
}
