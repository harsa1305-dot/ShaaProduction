import type { ProjectSummaryRecord } from "@/lib/creative/types";
import { resolveInformationalSelectionFromRecord } from "@/lib/creative/informational-selection";

/**
 * All 7 adaptive thinking modes mandated by SHAA AI Brain:
 *   - Domain modes (5): education, history_documentary, science_technology,
 *     entertainment_storytelling, episodic_anime
 *   - Format pacing modes (2): short_form_vertical (TikTok/Shorts), long_form_youtube (5-10m)
 */
export type AdaptiveDomainMode =
  | "education"
  | "history_documentary"
  | "science_technology"
  | "entertainment_storytelling"
  | "episodic_anime";

export type AdaptiveFormatMode =
  | "short_form_vertical"
  | "long_form_youtube"
  | "standard_horizontal";

export type AdaptiveThinkingMode = AdaptiveDomainMode | AdaptiveFormatMode;

export interface AdaptiveModeDirective {
  mode: AdaptiveThinkingMode;
  label: { id: string; en: string };
  reasoningPattern: string;
  narrativeArcBlueprint: string;
  hookStrategy: string;
  dialogueCadenceRule: string;
  visualStorytellingRule: string;
  antiGenericGuardrail: string;
}

export interface ResolvedAdaptiveBrainStrategy {
  domainMode: AdaptiveDomainMode;
  formatMode: AdaptiveFormatMode;
  activeModes: AdaptiveThinkingMode[];
  domainDirective: AdaptiveModeDirective;
  formatDirective: AdaptiveModeDirective;
  combinedPromptBlock: string;
  strategyFingerprint: string;
}

export const ADAPTIVE_MODE_DIRECTIVES: Readonly<
  Record<AdaptiveThinkingMode, AdaptiveModeDirective>
> = {
  education: {
    mode: "education",
    label: { id: "Edukasi Terstruktur", en: "Structured Education" },
    reasoningPattern:
      "Identify prerequisite intuition -> break down the core mechanism step-by-step -> anchor with a vivid concrete analogy -> synthesize actionable takeaway.",
    narrativeArcBlueprint:
      "Curiosity Question Hook -> Intuitive Foundation -> Cause-and-Effect Mechanism -> Concrete Everyday Example -> Crisp Recall Summary.",
    hookStrategy:
      "Open with a surprising misconception or crisp 'why does X happen?' paradox directly tied to the topic.",
    dialogueCadenceRule:
      "Clear conversational teaching rhythm; one concept per scene; avoid jargon walls unless immediately unpacked with an analogy.",
    visualStorytellingRule:
      "Use visual metaphors, real-world anime settings, expressive character reactions showing 'aha!' discovery, and sharp camera focus on key physical objects.",
    antiGenericGuardrail:
      "NEVER lecture in a flat studio monologue or force war-drama stakes onto calm educational clarity.",
  },
  history_documentary: {
    mode: "history_documentary",
    label: { id: "Sejarah & Dokumenter", en: "History & Documentary" },
    reasoningPattern:
      "Establish historical setting & stakes -> trace verified chronological turning points -> explain cause-and-effect consequences -> separate confirmed records from historical interpretation.",
    narrativeArcBlueprint:
      "Atmospheric Era Anchor Hook -> Context & Forces in Play -> Turning Point / Catalyst -> Verified Consequence -> Enduring Historical Meaning.",
    hookStrategy:
      "Drop the viewer immediately into a decisive historical moment, year, or landmark before zooming out to explain how it happened.",
    dialogueCadenceRule:
      "Measured, authoritative, respectful documentary cadence with purposeful dramatic pauses at turning points; zero fabricated dates or quotes.",
    visualStorytellingRule:
      "Attack on Titan / Wit Studio-inspired monumental architecture, period-authentic environments, dramatic directional sunlight/shadows, wide-to-tight cinematic reveal.",
    antiGenericGuardrail:
      "NEVER trap historical episodes inside a dark sci-fi room or present myth/speculation as verified archive fact.",
  },
  science_technology: {
    mode: "science_technology",
    label: { id: "Sains & Teknologi", en: "Science & Technology" },
    reasoningPattern:
      "State the physical/engineering problem -> explain underlying scientific principle -> walk through system components interacting causally -> evaluate real-world limits and impact.",
    narrativeArcBlueprint:
      "High-Contrast Phenomenon Hook -> Core Scientific Principle -> Step-by-Step System Interaction -> Real-World Constraints / Trade-offs -> Future Significance.",
    hookStrategy:
      "Lead with an astonishing physical scale, real engineering paradox, or concrete technical breakthrough.",
    dialogueCadenceRule:
      "Precision without stiffness: translate complex engineering terms into vivid active verbs; separate proven mechanisms from active research uncertainties.",
    visualStorytellingRule:
      "Attack on Titan / Wit Studio-inspired kinetic framing, high-contrast lighting across machinery/laboratories/natural phenomena, tactile motion cues showing physical forces in action.",
    antiGenericGuardrail:
      "NEVER hand-wave mechanisms with vague buzzwords or invent unsupported performance numbers.",
  },
  entertainment_storytelling: {
    mode: "entertainment_storytelling",
    label: { id: "Hiburan & Penceritaan Emosional", en: "Entertainment Storytelling" },
    reasoningPattern:
      "Define character desire and quiet emotional tension -> build escalating interpersonal beats -> pivot at a meaningful turning point -> resolve with emotional resonance rather than exposition dumps.",
    narrativeArcBlueprint:
      "Evocative Atmosphere & Inciting Beat -> Character Tension & Discovery -> Emotional Pivot / Twist -> Climax Choice -> Resonant Quiet Afterglow.",
    hookStrategy:
      "Start in medias res with a striking emotional image, unanswered letter/gesture, or immediate character friction.",
    dialogueCadenceRule:
      "Subtext over exposition: natural human speech with breathing pauses, character-specific quirks (Neoz dry/concise, Vara warm/perceptive, Yuji spontaneous/playful), NEVER robotic narration explaining feelings.",
    visualStorytellingRule:
      "Violet Evergarden / Kyoto Animation-inspired painterly watercolor environments, golden/twilight natural lighting, delicate eye/hand/wind acting beats, poetic shot rhythm.",
    antiGenericGuardrail:
      "NEVER turn entertainment drama into an explainer lecture, and NEVER violate Neoz+Vara strictly platonic canon.",
  },
  episodic_anime: {
    mode: "episodic_anime",
    label: { id: "Serial Anime Episodik", en: "Episodic Anime Series" },
    reasoningPattern:
      "Honor prior episode continuity -> establish this episode's standalone arc + serialized thread -> escalate stakes across acts -> resolve the episode beat while planting an authentic next-episode hook when endingType='open'.",
    narrativeArcBlueprint:
      "Cold Open Momentum -> Series Thread Callback -> Escalating Ensemble Clash -> Episode Climax -> Resolved Beat or Open Cliffhanger Lead-In.",
    hookStrategy:
      "Open mid-action or on an immediate consequence of the series premise so returning viewers feel momentum within 3 seconds.",
    dialogueCadenceRule:
      "Ensemble chemistry first: brisk character interplay, selective scene focus (1-3 characters per beat), distinct voices with zero repetitive recap speeches.",
    visualStorytellingRule:
      "Cinematic 2D TV anime staging obeying the locked content-type visual style (Violet Evergarden painterly for Entertainment; Wit Studio dramatic for Informational), strong continuity across lighting and props.",
    antiGenericGuardrail:
      "NEVER contradict prior episode summaries, NEVER repeat identical standing lineups, and NEVER alter official Neoz/Vara/Yuji designs.",
  },
  short_form_vertical: {
    mode: "short_form_vertical",
    label: { id: "Format Pendek Vertikal (TikTok / Shorts)", en: "Short-Form Vertical (TikTok / Shorts)" },
    reasoningPattern:
      "Compress ruthlessly to 1-3 highest-impact takeaways -> eliminate multi-clause tangents -> guarantee immediate 0-3s hook and punchy closing payoff.",
    narrativeArcBlueprint:
      "0-3s Instant Visual+Verbal Hook -> Single Sharp Escalating Core Sequence -> Memorable Punchline / Takeaway Payoff.",
    hookStrategy:
      "First sentence MUST arrest attention in <= 12 words with immediate visual motion — zero greeting, zero slow setup.",
    dialogueCadenceRule:
      "Tight, crisp spoken sentences (8-18 words per turn) at natural speaking speed — concise wording, NEVER sped-up robotic speech.",
    visualStorytellingRule:
      "9:16 vertical composition keeping faces and key hand/object motion centered in safe middle band, energetic cut rhythm every 4-8 seconds.",
    antiGenericGuardrail:
      "NEVER cram a 5-minute lecture into 30-60s; prioritize ruthlessly and preserve breathing space.",
  },
  long_form_youtube: {
    mode: "long_form_youtube",
    label: { id: "Format Panjang YouTube (5-10 Menit)", en: "Long-Form YouTube (5-10 Min)" },
    reasoningPattern:
      "Design distinct narrative chapters with progressive depth -> seed mid-video curiosity bridges to retain viewers -> give emotional/intellectual space to develop nuance -> build to a deeply earned synthesis.",
    narrativeArcBlueprint:
      "Compelling Hook & Promise (6-10%) -> Chaptered Rising Depth with Mini-Payoffs (80-84%) -> Synthesized Climax & Lasting Closing (8-10%).",
    hookStrategy:
      "Establish high-value narrative promise immediately, then earn viewer trust by opening Chapter 1 without filler preamble.",
    dialogueCadenceRule:
      "Varied conversational pacing across chapters: alternate crisp dialogue exchanges, reflective breathing moments, and clear chapter transitions.",
    visualStorytellingRule:
      "16:9 cinematic widescreen anime framing with distinct environment transitions per chapter, varied camera scale (grand establishing -> intimate close-up), sustained visual variety.",
    antiGenericGuardrail:
      "NEVER pad long-form runtime by repeating earlier scenes or looping generic banter.",
  },
  standard_horizontal: {
    mode: "standard_horizontal",
    label: { id: "Format Horizontal Standar (1-3 Menit)", en: "Standard Horizontal (1-3 Min)" },
    reasoningPattern:
      "Focus cleanly on 2-4 tightly connected causal beats in 16:9 widescreen framing without unnecessary detours.",
    narrativeArcBlueprint:
      "Focused Widescreen Hook -> Structured 2-3 Beat Development -> Clear Resolution.",
    hookStrategy:
      "Open directly with a vivid visual establishing beat and focused thesis or dramatic question.",
    dialogueCadenceRule:
      "Natural paced back-and-forth with clean scene transitions and zero wasted sentences.",
    visualStorytellingRule:
      "16:9 widescreen composition balancing character acting and expressive environment storytelling.",
    antiGenericGuardrail:
      "NEVER drag openings or leave the closing beat hanging without tying back to the hook.",
  },
};

/**
 * Resolves the Adaptive Thinking Strategy for a SHAA project by combining:
 *   1. Domain reasoning mode (education | history_documentary | science_technology |
 *      entertainment_storytelling | episodic_anime)
 *   2. Format pacing mode (short_form_vertical | long_form_youtube | standard_horizontal)
 *
 * Guarantees that DeepSeek NEVER applies one generic template across different content types,
 * categories, or runtimes.
 */
export function resolveAdaptiveBrainStrategy(
  project: Pick<
    ProjectSummaryRecord,
    | "contentType"
    | "platform"
    | "aspectRatio"
    | "targetDurationSeconds"
    | "genres"
    | "informationalCategory"
    | "presentationStyle"
    | "informationalSelection"
    | "seriesId"
    | "episodeNumber"
    | "endingType"
    | "workflowMode"
    | "ideaPrompt"
  >
): ResolvedAdaptiveBrainStrategy {
  let domainMode: AdaptiveDomainMode;

  if (project.contentType === "informational") {
    const infoSel =
      project.informationalSelection ??
      resolveInformationalSelectionFromRecord({
        contentType: "informational",
        informationalCategory: project.informationalCategory ?? null,
        presentationStyle: project.presentationStyle ?? null,
        genres: project.genres,
      });

    const cat = infoSel?.primaryCategory ?? "Education";
    const style = infoSel?.primaryPresentationStyle ?? "explainer";
    const genreBlob = `${project.genres.join(" ")} ${project.ideaPrompt}`.toLowerCase();

    if (
      cat === "History" ||
      cat === "Biography" ||
      style === "documentary" ||
      style === "timeline" ||
      /\b(sejarah|history|perang|kerajaan|mitologi|mythology|peradaban|dokumenter)\b/i.test(
        genreBlob
      )
    ) {
      domainMode = "history_documentary";
    } else if (
      cat === "Science" ||
      cat === "Technology" ||
      /\b(sains|science|teknologi|technology|fisika|kimia|biologi|reaktor|nuklir|komputer|ai|antariksa|quantum)\b/i.test(
        genreBlob
      )
    ) {
      domainMode = "science_technology";
    } else {
      domainMode = "education";
    }
  } else {
    const isSeriesEpisode =
      Boolean(project.seriesId) ||
      (typeof project.episodeNumber === "number" && project.episodeNumber > 1) ||
      project.endingType === "open";
    domainMode = isSeriesEpisode ? "episodic_anime" : "entertainment_storytelling";
  }

  let formatMode: AdaptiveFormatMode;
  if (
    project.aspectRatio === "9:16" ||
    project.platform === "tiktok" ||
    project.platform === "short" ||
    project.workflowMode === "post_short" ||
    project.targetDurationSeconds <= 75
  ) {
    formatMode = "short_form_vertical";
  } else if (project.targetDurationSeconds >= 240) {
    formatMode = "long_form_youtube";
  } else {
    formatMode = "standard_horizontal";
  }

  const domainDirective = ADAPTIVE_MODE_DIRECTIVES[domainMode];
  const formatDirective = ADAPTIVE_MODE_DIRECTIVES[formatMode];
  const activeModes: AdaptiveThinkingMode[] = [domainMode, formatMode];

  const combinedPromptBlock = [
    `ADAPTIVE THINKING STRATEGY (NEVER USE ONE GENERIC TEMPLATE):`,
    `- Primary Domain Mode: ${domainDirective.label.en} (${domainMode})`,
    `  * Reasoning Pattern: ${domainDirective.reasoningPattern}`,
    `  * Narrative Arc Blueprint: ${domainDirective.narrativeArcBlueprint}`,
    `  * Hook Strategy: ${domainDirective.hookStrategy}`,
    `  * Dialogue Cadence: ${domainDirective.dialogueCadenceRule}`,
    `  * Visual Storytelling: ${domainDirective.visualStorytellingRule}`,
    `  * Guardrail: ${domainDirective.antiGenericGuardrail}`,
    `- Format Pacing Mode: ${formatDirective.label.en} (${formatMode})`,
    `  * Pacing Logic: ${formatDirective.reasoningPattern}`,
    `  * Format Arc: ${formatDirective.narrativeArcBlueprint}`,
    `  * Format Hook: ${formatDirective.hookStrategy}`,
    `  * Format Cadence: ${formatDirective.dialogueCadenceRule}`,
    `  * Framing Discipline: ${formatDirective.visualStorytellingRule}`,
    `  * Guardrail: ${formatDirective.antiGenericGuardrail}`,
  ].join("\n");

  return {
    domainMode,
    formatMode,
    activeModes,
    domainDirective,
    formatDirective,
    combinedPromptBlock,
    strategyFingerprint: `${domainMode}+${formatMode}`,
  };
}
