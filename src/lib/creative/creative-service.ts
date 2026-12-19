import {
  AdaptiveMemoryStore,
  buildIntelligentDurationPlan,
  enforcePermanentStyleLockOnStory,
  HybridLearningEngine,
  KnowledgeEngine,
  reconcileSceneDurationsToTarget,
  resolveAdaptiveBrainStrategy,
  resolveFixedBrainModelIdentity,
  resolvePermanentStyleLockForProject,
  runDeepSeekAiBrain,
  type FixedBrainModelIdentity,
  type IntelligentDurationPlan,
  type MultiLayerEvaluationReport,
  type PermanentAnimeStyleLock,
  type ResolvedAdaptiveBrainStrategy,
  type ResourceLedgerSummary,
  type RiskAdaptiveResearchPlan,
  type RuleEngineReport,
  type ScriptQualityValidationReport,
  type ShaaAiBrainTrace,
  type StrictDurationEvaluation,
  type StyleLockValidationReport,
} from "@/lib/brain";
import {
  buildCharacterDraftDialogueLine,
  buildIdentityBiblePromptBlock,
  getRelationshipDynamicsForCast,
  isOfficialMascotSlug,
  resolveCharacterActingDirection,
} from "@/lib/mascots/character-identity-bible";
import {
  getOfficialMascot,
  OFFICIAL_MASCOTS,
  type MascotSlug,
} from "@/lib/mascots/official-mascots";
import {
  enforceProjectCastDiscipline,
  selectDynamicShotForClip,
} from "@/lib/production/cinematography-pacing";
import {
  buildInformationalDirectionPromptBlock,
  PRESENTATION_STYLE_METADATA,
  resolveInformationalSelectionFromRecord,
} from "./informational-selection";
import { splitDurationIntoDualProviderClips } from "@/lib/production/clip-planner";
import {
  buildPipelineArtDirectionSpec,
  buildVisualProfileNegativeConstraints,
  buildVisualProfilePromptDirective,
  resolveProjectVisualProfileConfig,
} from "@/lib/production/visual-profiles";
import { normalizeGenerationResolution } from "@/lib/providers/cost-calculator";
import { ProviderError } from "@/lib/providers/errors";
import { AI_SOCKET_TIMEOUT_MS } from "@/lib/providers/timeout-policy";
import {
  buildStudioSystemPrefix,
  compactSeriesContinuity,
  computeBrainStageMaxTokens,
  DEEPSEEK_OUTPUT_BUDGETS,
  type DeepSeekCompletionResult,
  type SumopodDeepSeekAdapter,
} from "@/lib/providers/sumopod-deepseek";
import type { AutonomousResearchOutput } from "@/lib/research/types";
import {
  CANONICAL_DIALOGUE_EMOTIONS,
  normalizeDialogueEmotion,
  normalizeInterruptionMode,
} from "@/lib/voice/expressive-cues";
import { buildIndonesianLocalizationPromptRules } from "@/lib/voice/localization";
import {
  resolveEffectiveCastSelection,
  structuredStoryOutputSchema,
  type ProjectSummaryRecord,
  type SceneCharacterAssignment,
  type StructuredStoryOutput,
} from "./types";

const OFFICIAL_MASCOT_SLUGS = new Set<string>(OFFICIAL_MASCOTS.map((m) => m.slug));

function isMascotSlug(slug: string): slug is MascotSlug {
  return isOfficialMascotSlug(slug);
}

function getCharacterDisplayName(slug: string): string {
  const norm = slug.trim().toLowerCase();
  if (isMascotSlug(norm)) return getOfficialMascot(norm).name;
  return norm
    .split(/[_-]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

/**
 * Delegates inter-character relationship directives to the single-source-of-truth
 * Character Identity & Personality Bible (never duplicates canon, never invents
 * unapproved romance/backstory, never references unselected official mascots).
 */
function buildCastDynamicsGuidance(selectedSlugs: string[]): string[] {
  return getRelationshipDynamicsForCast(selectedSlugs, "en");
}

/**
 * Strips or rejects any attempt by an LLM response to overwrite canonical official mascots
 * (`neoz`, `vara`, `yuji`). Their visual designs and personalities are strictly immutable.
 */
export function filterProtectedNewCharacters(
  newCharacters: StructuredStoryOutput["newCharacters"]
): {
  allowed: StructuredStoryOutput["newCharacters"];
  strippedOfficialSlugs: string[];
} {
  const allowed: StructuredStoryOutput["newCharacters"] = [];
  const strippedOfficialSlugs: string[] = [];

  for (const ch of newCharacters) {
    const norm = ch.slug.trim().toLowerCase();
    if (OFFICIAL_MASCOT_SLUGS.has(norm)) {
      strippedOfficialSlugs.push(norm);
      continue;
    }
    allowed.push({ ...ch, slug: norm });
  }

  return { allowed, strippedOfficialSlugs };
}

/**
 * Ensures every scene duration stays strictly in `[4, 12]` seconds (dual-provider compatible
 * with KiosAPI.com 4..15s AND Kiosapi.id 4..12s, plus `public.scenes` CHECK `between 4 and 15`).
 */
export function normalizeStorySceneDurations(
  story: StructuredStoryOutput,
  targetDurationSeconds: number,
  fallbackCharacterSlug = "neoz"
): StructuredStoryOutput {
  const clampedScenes = story.scenes.map((scene, idx) => {
    const dur = Math.max(4, Math.min(12, Math.round(scene.durationSeconds)));
    const safeDialogue = scene.dialogueLines.map((line) => {
      const start = Math.max(0, Math.min(dur - 0.5, line.startSec));
      const end = Math.max(start + 0.3, Math.min(dur, line.endSec));
      const normalizedEmotion = normalizeDialogueEmotion(line.emotion);
      const interruptionMode = normalizeInterruptionMode(line.interruptionMode);
      const pauseBeforeMs =
        typeof line.pauseBeforeMs === "number" && Number.isFinite(line.pauseBeforeMs)
          ? Math.max(0, Math.min(5000, Math.round(line.pauseBeforeMs)))
          : undefined;
      const pauseAfterMs =
        typeof line.pauseAfterMs === "number" && Number.isFinite(line.pauseAfterMs)
          ? Math.max(0, Math.min(5000, Math.round(line.pauseAfterMs)))
          : undefined;
      return {
        ...line,
        speakerSlug: line.speakerSlug.trim().toLowerCase(),
        startSec: Math.round(start * 100) / 100,
        endSec: Math.round(end * 100) / 100,
        emotion: normalizedEmotion.canonicalEmotion,
        interruptionMode,
        ...(pauseBeforeMs !== undefined ? { pauseBeforeMs } : {}),
        ...(pauseAfterMs !== undefined ? { pauseAfterMs } : {}),
        ...(normalizedEmotion.warning
          ? { emotionNormalizationWarning: normalizedEmotion.warning }
          : {}),
      };
    });
    const normalizedSlugs = [
      ...new Set(scene.characterSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
    ];
    const normalizedAssignments: SceneCharacterAssignment[] =
      scene.characterAssignments && scene.characterAssignments.length > 0
        ? scene.characterAssignments.map((a) => ({
            ...a,
            characterSlug: a.characterSlug.trim().toLowerCase(),
          }))
        : normalizedSlugs.map((slug, sIdx) => ({
            characterSlug: slug,
            role: sIdx === 0 ? "lead" : "supporting",
            actingNotes: scene.actingDirection.expression,
            interactionNotes:
              normalizedSlugs.length > 1
                ? `Interacts naturally with ${normalizedSlugs
                    .filter((other) => other !== slug)
                    .map(getCharacterDisplayName)
                    .join(", ")}`
                : "Solo focus beat",
          }));
    return {
      ...scene,
      sceneNumber: idx + 1,
      durationSeconds: dur,
      characterSlugs: normalizedSlugs.length > 0 ? normalizedSlugs : [fallbackCharacterSlug],
      characterAssignments: normalizedAssignments,
      dialogueLines: safeDialogue,
    };
  });

  // Reconcile durations smoothly across ALL scenes so sum matches targetDurationSeconds cleanly
  const reconciled = reconcileSceneDurationsToTarget(clampedScenes, targetDurationSeconds, {
    minClipSeconds: 4,
    maxClipSeconds: 12,
  });

  return { ...story, scenes: reconciled.scenes };
}

/**
 * Builds KV-prefix-cache-friendly system + user messages for Sumopod DeepSeek V4.1 Flash.
 */
export function buildCreativeStoryMessages(params: {
  project: ProjectSummaryRecord;
  previousEpisodeSummaries?: string[];
  revisionFeedback?: string;
  customCharacterProfiles?: Array<{
    slug: string;
    name: string;
    role?: string;
    personalitySpec?: string;
    visualSummary?: string;
  }>;
  verifiedSources?: Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
  }>;
  autonomousResearch?: AutonomousResearchOutput | null;
}): Array<{ role: "system" | "user"; content: string }> {
  const targetClips = splitDurationIntoDualProviderClips(
    params.project.targetDurationSeconds,
    params.project.targetDurationSeconds <= 60 ? 6 : 8
  );
  const { presenterSlug, presenterSlugs, mainCastSlugs } = resolveEffectiveCastSelection({
    presenterSlug: params.project.presenterSlug,
    presenterSlugs: params.project.presenterSlugs,
    mainCastSlugs: params.project.mainCastSlugs,
  });
  const presenters = presenterSlugs.map((slug) => getOfficialMascot(slug));
  const presenter = presenterSlug ? getOfficialMascot(presenterSlug) : null;
  const narrator =
    params.project.narratorSlug && isMascotSlug(params.project.narratorSlug)
      ? getOfficialMascot(params.project.narratorSlug)
      : null;
  const effectiveInformationalSelection =
    params.project.contentType === "informational"
      ? params.project.informationalSelection ??
        resolveInformationalSelectionFromRecord({
          contentType: params.project.contentType,
          informationalCategory: params.project.informationalCategory ?? null,
          presentationStyle: params.project.presentationStyle ?? null,
          genres: params.project.genres,
        })
      : null;
  const styleLock = resolvePermanentStyleLockForProject(params.project);
  const adaptiveStrategy = resolveAdaptiveBrainStrategy(params.project);
  const durationPlan = buildIntelligentDurationPlan({
    targetDurationSeconds: params.project.targetDurationSeconds,
    language: params.project.dialogueLanguage,
    contentType: params.project.contentType,
    ideaPrompt: params.project.ideaPrompt,
    verifiedFactCount: params.autonomousResearch?.verifiedFacts.length ?? 0,
  });
  const resolvedVisualProfile = resolveProjectVisualProfileConfig({
    contentType: params.project.contentType,
    genres: params.project.genres,
    informationalCategory:
      effectiveInformationalSelection?.primaryCategory ??
      params.project.informationalCategory ??
      null,
    presentationStyle:
      effectiveInformationalSelection?.primaryPresentationStyle ??
      params.project.presentationStyle ??
      null,
    informationalSelection: effectiveInformationalSelection,
    ideaPrompt: params.project.ideaPrompt,
    overrideProfile: styleLock.lockedProfile,
    overrideIntensity: params.project.visualIntensity ?? null,
    overridePalette:
      styleLock.lockedProfile === "entertainment_anime"
        ? params.project.entertainmentPalette ?? null
        : null,
    overrideFlags: params.project.visualEffectFlags ?? null,
    aspectRatio: params.project.aspectRatio,
  });
  const visualProfileDirective = buildVisualProfilePromptDirective(resolvedVisualProfile);
  const visualProfileNegatives = buildVisualProfileNegativeConstraints(resolvedVisualProfile);
  const artDirectionSpec = buildPipelineArtDirectionSpec(resolvedVisualProfile);
  const effectiveWorkflowMode =
    params.project.workflowMode ??
    (params.project.platform === "youtube" ? "post_youtube" : "post_short");
  const effectiveMotionMode = params.project.motionMode ?? "smooth_24fps";
  const effectiveGenRes = normalizeGenerationResolution(
    params.project.generationResolution,
    params.project.targetResolution
  );
  const allAllowedSlugs = [
    ...new Set([
      ...presenterSlugs,
      ...(narrator ? [narrator.slug] : []),
      ...mainCastSlugs,
    ]),
  ];
  const customBySlug = new Map(
    (params.customCharacterProfiles ?? []).map((c) => [c.slug.trim().toLowerCase(), c])
  );
  const castProfilesBlock = allAllowedSlugs
    .map((slug) => {
      if (isMascotSlug(slug)) {
        const isPres = presenterSlugs.includes(slug);
        const roleTag =
          isPres && mainCastSlugs.includes(slug)
            ? "Presenter + Main Cast (Official Locked Mascot)"
            : isPres
              ? "Presenter Host (Official Locked Mascot)"
              : "Main Cast (Official Locked Mascot)";
        return buildIdentityBiblePromptBlock(
          slug,
          roleTag,
          params.project.dialogueLanguage
        );
      }
      const custom = customBySlug.get(slug);
      return `- ${custom?.name ?? getCharacterDisplayName(slug)} (slug: '${slug}', Main Cast Custom, role: ${custom?.role ?? "supporting"}): Personality="${custom?.personalitySpec ?? "Distinct original persona matching story tone"}" | Visual="${custom?.visualSummary ?? "Consistent anime design locked once approved"}"`;
    })
    .join("\n");
  const activeCastDisplayNames = allAllowedSlugs.map((slug) =>
    isMascotSlug(slug)
      ? getOfficialMascot(slug).name
      : customBySlug.get(slug)?.name ?? getCharacterDisplayName(slug)
  );
  const dynamicsNotes = buildCastDynamicsGuidance(allAllowedSlugs);
  const localizationRules = buildIndonesianLocalizationPromptRules(
    params.project.dialogueLanguage,
    activeCastDisplayNames
  );

  const continuity = compactSeriesContinuity({
    seriesTitle: params.project.seriesTitle ?? params.project.title,
    genres: params.project.genres,
    endingType: params.project.endingType,
    dialogueLanguage: params.project.dialogueLanguage,
    previousEpisodeSummaries: params.previousEpisodeSummaries ?? [],
  });

  const presenterLabelList = presenters.map((p) => `${p.name} (${p.slug})`).join(", ");
  const taskDirective = [
    "Generate a complete, production-ready 2D Japanese TV anime episode Creative Package as STRICT JSON matching the requested schema.",
    "VISUAL QUALITY LOCK (2D TV ANIME ONLY): Every scene promptVisual and storyboard MUST direct authentic 2D Japanese TV anime cel-shaded animation ONLY — strictly NO 3D CGI, NO photorealistic live-action rendering, NO hybrid 2D/3D anime, and NO static slideshow or Ken-Burns stills.",
    `Each scene durationSeconds MUST be an integer between 4 and 12 (recommended breakdown: [${targetClips.join(", ")}] seconds totaling ${params.project.targetDurationSeconds}s).`,
    "NEVER put neoz, vara, or yuji inside newCharacters — reference them strictly by slug ('neoz', 'vara', 'yuji') using their official canonical designs without altering hair, outfit, eyes, or personality.",
    `CAST DISCIPLINE: Use ONLY the selected Main Cast${presenters.length > 0 ? " and Presenter(s)" : ""} (${allAllowedSlugs.join(", ")}) for official mascots — NEVER inject unselected official mascots into scenes or dialogue.`,
    allAllowedSlugs.length > 1
      ? "MULTI-CHARACTER DIRECTION: Write authentic back-and-forth character interactions, contrasting reactions, and selective per-scene character assignments (1 to N characters per scene as the drama requires — do NOT dump every character passively into every scene). Populate `characterAssignments` per scene with `characterSlug`, `role`, `actingNotes`, and `interactionNotes`."
      : "SOLO CHARACTER DIRECTION: Focus deeply on expressive solo acting, visual storytelling, camera dynamics, and populate `characterAssignments` accurately.",
    presenters.length > 1
      ? `VISUAL MULTI-PRESENTER MODE (${presenters.length} CO-HOSTS): ${presenterLabelList} co-host on screen together with natural banter and balanced presentation.`
      : presenter
        ? `VISUAL PRESENTER MODE: ${presenter.name} (${presenter.slug}) acts as the designated on-screen Presenter/Host framing the episode cleanly.`
        : "NO-PRESENTER MODE: There is NO on-screen host/presenter framing — tell the story directly through natural in-world narrative and Main Cast interactions.",
    narrator
      ? `OWNER-SELECTED NARRATOR VOICE (STRICT OWNER CONTROL — SEPARATE FROM VISUAL PRESENTER): ${narrator.name} (${narrator.slug}) is the owner-selected Narrator Voice. NEVER silently switch or override the narrator voice and NEVER invent unauthorized recurring host/narrator personas.`
      : "NARRATOR VOICE POLICY: Use ONLY the selected cast/presenter voices (Neoz, Vara, or Yuji where selected). NEVER invent unauthorized recurring narrator personas or override owner voice choices.",
    `PERMANENT ANIME STYLE LOCK (${styleLock.referenceInspiration}): ${styleLock.copyrightSafetyRule}`,
    `ADAPTIVE STRATEGY (${adaptiveStrategy.strategyFingerprint}): ${adaptiveStrategy.domainDirective.reasoningPattern} | ${adaptiveStrategy.formatDirective.reasoningPattern}`,
    ...durationPlan.durationPromptDirectives,
    `CATEGORY-AWARE VISUAL DIRECTION (${artDirectionSpec.artisticReferenceLabel}): ${visualProfileDirective}${
      visualProfileNegatives.length > 0
        ? ` Visual Negative Guardrails: ${visualProfileNegatives.join(" ")}`
        : ""
    }`,
    `FULL-PIPELINE ART DIRECTION (NEVER ONE GENERIC STYLE, NOT JUST A COLOR FILTER): Storyboard=${artDirectionSpec.storyboardRule} | Animation=${artDirectionSpec.animationRule} | Camera=${artDirectionSpec.cameraRule} | Lighting & Background=${artDirectionSpec.lightingAndBackgroundRule} | Discipline=${artDirectionSpec.antiGenericStyleRule}`,
    "STORY-DRIVEN SCENE DIRECTION & LIVING ANIMATION (MANDATORY): Every scene promptVisual MUST describe concrete physical character actions, blocking, facial expressions, blinking, hand gestures, hair/clothing secondary motion, and authentic topic-grounded 2D anime environments (NEVER trap presenters in a generic dark sci-fi room when the topic calls for real historical, natural, or narrative settings). NEVER repeat the same shot type, standing lineup, or verbatim dialogue line across scenes. Camera movement alone is NOT animation.",
    params.project.contentType === "entertainment"
      ? "ENTERTAINMENT CINEMATOGRAPHY & ENVIRONMENT CRAFT (Violet Evergarden / Kyoto Animation-inspired): Compose poetic, emotionally nuanced anime shots (wide painterly establishing landscapes/interiors, delicate hand/eye close-ups, medium emotional beats, over-the-shoulder, side profiles, sunlight/wind environmental details) rather than repetitive centered portraits. Keep characters detailed and crisp 2D anime while placing lush painterly watercolor artistry primarily in the environment backgrounds."
      : "INFORMATIONAL CINEMATOGRAPHY & VISUAL STORYTELLING (Attack on Titan / Wit Studio-inspired): Compose dramatic, high-impact cinematic anime shots rooted in the real topic setting (monumental architecture, historical atmospheres, dramatic directional lighting, low-angle/wide/close-up shot escalation, intense expressive character acting) rather than stiff talking-head studio lineups.",
    effectiveWorkflowMode === "post_youtube"
      ? "WORKFLOW MODE (POST YOUTUBE 16:9 + 30s TIKTOK TEASER): Structure the full-length narrative cleanly for YouTube without filler padding, and ensure the opening or pivotal beat includes a sharp, self-contained ~30-second vertical promotional teaser hook."
      : `WORKFLOW MODE (POST SHORT 9:16 — ${(params.project.shortFormPlatforms ?? [params.project.platform === "tiktok" ? "tiktok" : "youtube_shorts"]).join(" + ")}): Open with an immediate visual & verbal hook in the first 3 seconds, use concise punchy dialogue, and keep vertical 9:16 framing readable without filler.`,
    `ANIME MOTION CADENCE (${effectiveMotionMode}): Write cameraDirection cleanly distinguishing deliberate character acting shots (suited for 12-in-24 Animate-on-Twos) from smooth 24 FPS camera pans, tracking moves, and close-up dialogue lip-sync beats.`,
    params.project.contentType === "informational"
      ? [
          `INFORMATIONAL RESEARCH INTEGRITY (${effectiveInformationalSelection?.primaryCategory ?? params.project.informationalCategory ?? params.project.genres[0] ?? "General"} · style: ${effectiveInformationalSelection?.primaryPresentationStyle ?? params.project.presentationStyle ?? "explainer"}): Identify topic scope clearly, separate verified facts from interpretation and uncertainty, cross-check important claims across supplied sources, associate claims explicitly with supplied sources, and NEVER fabricate statistics, quotes, dates, names, URLs, or unverified citations. Use an appropriate restrained tone without forcing battle/action drama onto light educational topics.`,
          effectiveInformationalSelection
            ? buildInformationalDirectionPromptBlock(effectiveInformationalSelection)
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : "ENTERTAINMENT MODE (ADAPTIVE CREATIVE DIRECTION): Shape an original, engaging anime narrative organically tailored to the requested duration and genre — never force artificial plot twists, melodrama, or cliffhangers if quiet emotion, humor, slice-of-life, suspense, or slice-of-action serves the concept better. Visual-only scenes (0 spoken dialogue lines) are encouraged when silent acting or visual payoff lands stronger. Produce ONE cohesive video unless the owner explicitly requested a series/multi-episode run.",
    `ALL dialogue lines MUST be written strictly in ${params.project.dialogueLanguage === "id" ? "natural Indonesian (Bahasa Indonesia)" : "natural English"}.`,
    `VOICE & EXPRESSIVE DIALOGUE DIRECTION (KiosAPI.id MiniMax Speech 2.8 compatible): For EVERY dialogueLines item, set \`emotion\` strictly to one of the 17 canonical emotions [${CANONICAL_DIALOGUE_EMOTIONS.join(", ")}], set \`pauseBeforeMs\` (integer 0..5000) and \`pauseAfterMs\` (integer 0..5000) for conversational breath timing, and set \`interruptionMode\` to "none", "tight_turn" (quick banter reply), or "overlap_interrupt" (energetic cutoff/interruption such as Yuji cutting in). Shape natural TTS cadence using clean natural dialogue punctuation (commas, ellipses "...", em-dashes "—", exclamation/question marks) — NEVER write SSML tags or unsupported pitch/intonation markup.`,
    "PERSONALITY & ACTING CONTINUITY (OWNER-APPROVED FINAL): Keep every selected character's personality, speaking cadence, and physical acting tendencies unmistakably distinct and consistent across every scene, episode, genre, and language. Never flatten dialogue into interchangeable lines. Keep all official mascot bonds strictly platonic friendship/teamwork — NEVER add romance, couple framing, flirting, romantic jealousy, love confessions, or romantic subtext, and NEVER invent unapproved trauma, fears, or backstory.",
    localizationRules,
  ].join("\n");

  const sourcesText =
    params.verifiedSources && params.verifiedSources.length > 0
      ? `\nVerified Informational Sources (isolated to this project):\n${JSON.stringify(
          params.verifiedSources,
          null,
          2
        )}`
      : params.project.contentType === "informational"
        ? "\nVerified Informational Sources: None supplied yet (leave researchSources as [] and avoid fabricating citations)."
        : "";

  const revisionText = params.revisionFeedback?.trim()
    ? `\nOwner Targeted Revision Feedback (MUST address in this new version):\n${params.revisionFeedback.trim()}`
    : "";

  const researchRecordText =
    params.project.contentType === "informational" && params.project.researchRecord
      ? `\nStructured Informational Research Record (separate verified facts from interpretation & uncertainty):\n${JSON.stringify(
          params.project.researchRecord,
          null,
          2
        )}`
      : "";

  const autonomousResearchText =
    params.autonomousResearch && params.autonomousResearch.researchPerformed
      ? `\nAutonomous Live Internet Research Synthesis (executed by DeepSeek across [${params.autonomousResearch.searchBackendUsed.join(", ")}], ${params.autonomousResearch.queriesExecuted.length} queries, ${params.autonomousResearch.pagesRead.filter((p) => p.ok).length} webpages opened & read):\n${JSON.stringify(
          {
            executiveSummary: params.autonomousResearch.executiveSummary,
            verifiedFacts: params.autonomousResearch.verifiedFacts.slice(0, 12),
            conflictingOrUncertainPoints:
              params.autonomousResearch.conflictingOrUncertainPoints.slice(0, 6),
          },
          null,
          2
        )}`
      : "";

  const userPrompt = [
    continuity,
    `Project Title: ${params.project.title}`,
    `Episode: ${params.project.episodeNumber ?? 1}${params.project.episodeTitle ? ` — ${params.project.episodeTitle}` : ""}`,
    `Content Type: ${params.project.contentType} | Workflow Mode: ${effectiveWorkflowMode} | Platform: ${params.project.platform}${
      effectiveInformationalSelection
        ? ` | Primary Category: ${effectiveInformationalSelection.primaryCategory}${
            effectiveInformationalSelection.supportingCategories.length > 0
              ? ` | Supporting Categories: ${effectiveInformationalSelection.supportingCategories.join(", ")}`
              : ""
          } | Primary Presentation Style: ${effectiveInformationalSelection.primaryPresentationStyle}${
            effectiveInformationalSelection.supportingPresentationStyle
              ? ` | Supporting Style: ${effectiveInformationalSelection.supportingPresentationStyle}`
              : ""
          } | Selection Mode: ${effectiveInformationalSelection.selectionMode}${
            effectiveInformationalSelection.ownerOverridden ? " (Owner Overridden)" : ""
          }`
        : params.project.informationalCategory
          ? ` | Category: ${params.project.informationalCategory}${
              params.project.presentationStyle
                ? ` | Presentation Style: ${params.project.presentationStyle}`
                : ""
            }`
          : ""
    }`,
    `Visual Profile: ${resolvedVisualProfile.profile} (${resolvedVisualProfile.intensity}${
      resolvedVisualProfile.entertainmentPalette
        ? `, palette=${resolvedVisualProfile.entertainmentPalette}`
        : ""
    }) | Motion Mode: ${effectiveMotionMode}`,
    `Aspect Ratio: ${params.project.aspectRatio} | Generation Resolution: ${effectiveGenRes} | Final Export Resolution: ${params.project.targetResolution} @ 24 FPS`,
    `Target Duration: ${params.project.targetDurationSeconds}s (${targetClips.length} scenes recommended: ${targetClips.join("+")}s)`,
    `Optional Visual Presenter(s): ${presenters.length > 0 ? presenterLabelList : "None (Tanpa Presenter — Pure Narrative)"}`,
    `Owner-Selected Narrator Voice: ${narrator ? `${narrator.name} (${narrator.slug})` : "Follow Selected Cast (No Separate Narrator)"}`,
    `Selected Main Cast (${mainCastSlugs.length}): ${mainCastSlugs.join(", ")}`,
    `Character Profiles (Canonical Visual & Personality Specs — DO NOT ALTER OFFICIAL MASCOTS):\n${castProfilesBlock}`,
    dynamicsNotes.length > 0
      ? `Character Relationship & Interaction Dynamics:\n${dynamicsNotes.map((d) => `- ${d}`).join("\n")}`
      : "",
    `Owner Idea Prompt:\n${params.project.ideaPrompt}`,
    researchRecordText,
    autonomousResearchText,
    sourcesText,
    revisionText,
    "",
    "Return ONLY a JSON object with keys: title, synopsis, hook, storyOutline, conflict, plotTwist, climax, ending, researchSources[], newCharacters[], environments[], scenes[] (each with sceneNumber, title, durationSeconds 4..12, environmentName, promptVisual, cameraDirection, actingDirection{expression,posture,pacing}, dialogueLines[{id,speakerSlug,speakerName,text,startSec,endSec,emotion,pauseBeforeMs,pauseAfterMs,interruptionMode,faceSafeZone}], audioDirection{mood,bgmCue,sfxCues[],ambientCue,nativeAudioEnabled}, subtitleDirection{position,speakerStyled,notes}, continuityNotes, characterSlugs[], characterAssignments[{characterSlug,role,actingNotes,interactionNotes}], inputMode, storyboards[{panelOrder,shotType,framingNotes,actionDescription}]).",
  ]
    .filter(Boolean)
    .join("\n");

  return [
    { role: "system", content: buildStudioSystemPrefix(taskDirective) },
    { role: "user", content: userPrompt },
  ];
}

/**
 * Generates a $0.00 deterministic structured blueprint derived strictly from the owner's
 * project prompt, optional presenter, and selected multi-character `mainCastSlugs`.
 * Clearly marked `generationSource: "draft_template"` — NEVER claimed as live DeepSeek AI output!
 * Strictly NEVER injects unselected official mascots into scenes or dialogue.
 */
export function buildZeroCostDraftStoryTemplate(params: {
  project: ProjectSummaryRecord;
  revisionFeedback?: string;
  verifiedSources?: Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
    verified?: boolean;
  }>;
}): StructuredStoryOutput {
  const { project } = params;
  const isId = project.dialogueLanguage === "id";
  const chunks = splitDurationIntoDualProviderClips(
    project.targetDurationSeconds,
    project.targetDurationSeconds <= 36 ? 6 : 10
  );
  const { presenterSlug, presenterSlugs, mainCastSlugs } = resolveEffectiveCastSelection({
    presenterSlug: project.presenterSlug,
    presenterSlugs: project.presenterSlugs,
    mainCastSlugs: project.mainCastSlugs,
  });
  const presenters = presenterSlugs.map((slug) => getOfficialMascot(slug));
  const activeCastOrder = [...new Set([...presenterSlugs, ...mainCastSlugs])];
  const primaryLeadSlug = activeCastOrder[0] ?? presenterSlug ?? "neoz";
  const primaryLeadName = getCharacterDisplayName(primaryLeadSlug);
  const allCastNames = activeCastOrder.map(getCharacterDisplayName);
  const presenterNamesId =
    presenters.length === 1
      ? presenters[0]!.name
      : presenters.length === 2
        ? `${presenters[0]!.name} dan ${presenters[1]!.name}`
        : presenters.length === 3
          ? `${presenters[0]!.name}, ${presenters[1]!.name}, dan ${presenters[2]!.name}`
          : "";
  const presenterNamesEn =
    presenters.length === 1
      ? presenters[0]!.name
      : presenters.length === 2
        ? `${presenters[0]!.name} and ${presenters[1]!.name}`
        : presenters.length === 3
          ? `${presenters[0]!.name}, ${presenters[1]!.name}, and ${presenters[2]!.name}`
          : "";
  const effectiveDraftInfoSelection =
    project.contentType === "informational"
      ? project.informationalSelection ??
        resolveInformationalSelectionFromRecord({
          contentType: project.contentType,
          informationalCategory: project.informationalCategory ?? null,
          presentationStyle: project.presentationStyle ?? null,
          genres: project.genres,
        })
      : null;
  const draftStyleMeta = effectiveDraftInfoSelection
    ? PRESENTATION_STYLE_METADATA[effectiveDraftInfoSelection.primaryPresentationStyle]
    : null;
  const resolvedDraftVisualProfile = resolveProjectVisualProfileConfig({
    contentType: project.contentType,
    genres: project.genres,
    informationalCategory:
      effectiveDraftInfoSelection?.primaryCategory ?? project.informationalCategory ?? null,
    presentationStyle:
      effectiveDraftInfoSelection?.primaryPresentationStyle ?? project.presentationStyle ?? null,
    informationalSelection: effectiveDraftInfoSelection,
    ideaPrompt: project.ideaPrompt,
    overrideProfile: project.visualProfile ?? null,
    overrideIntensity: project.visualIntensity ?? null,
    overridePalette: project.entertainmentPalette ?? null,
    overrideFlags: project.visualEffectFlags ?? null,
    aspectRatio: project.aspectRatio,
  });
  const draftArtDirection = buildPipelineArtDirectionSpec(resolvedDraftVisualProfile);
  const cleanTopicEnvLabel = project.title.trim().slice(0, 48) || "Story World";
  const envName =
    project.contentType === "informational"
      ? `Dramatic 2D Anime Archive & ${cleanTopicEnvLabel} Vista`
      : `Painterly Cinematic ${cleanTopicEnvLabel} Overlook`;

  const revisionNote = params.revisionFeedback?.trim()
    ? ` [Revision note: ${params.revisionFeedback.trim()}]`
    : "";

  let prevDraftShotLabel: string | null = null;
  const usedDraftDialogue = new Set<string>();

  const scenes: StructuredStoryOutput["scenes"] = chunks.map((dur, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === chunks.length - 1;
    const isClimax = idx === Math.floor(chunks.length / 2) && chunks.length >= 3;

    // Selectively assign 1..N characters per scene (never dumping unselected mascots!)
    let sceneSlugs: string[];
    if (isFirst && presenterSlugs.length > 0) {
      sceneSlugs = [...new Set([...presenterSlugs, ...(activeCastOrder.length === 1 ? [primaryLeadSlug] : [])])];
    } else if (activeCastOrder.length === 1) {
      sceneSlugs = [primaryLeadSlug];
    } else if (isFirst) {
      sceneSlugs = [primaryLeadSlug];
    } else if (isClimax || isLast) {
      sceneSlugs = [...activeCastOrder];
    } else {
      const a = activeCastOrder[idx % activeCastOrder.length]!;
      const b = activeCastOrder[(idx + 1) % activeCastOrder.length]!;
      sceneSlugs = [...new Set([a, b])];
    }

    const leadSlug = sceneSlugs[0]!;
    const leadName = getCharacterDisplayName(leadSlug);
    const partnerSlug = sceneSlugs.length > 1 ? sceneSlugs[1]! : null;
    const partnerName = partnerSlug ? getCharacterDisplayName(partnerSlug) : null;
    const leadAura = isMascotSlug(leadSlug)
      ? getOfficialMascot(leadSlug).tagline.en
      : "Distinct expressive anime focus";

    const beatKind: "hook" | "development" | "climax" | "resolution" | "cliffhanger" =
      isFirst
        ? "hook"
        : isLast
          ? project.endingType === "open"
            ? "cliffhanger"
            : "resolution"
          : isClimax
            ? "climax"
            : "development";

    const beatRole = isFirst
      ? "Hook"
      : isLast
        ? project.endingType === "open"
          ? "Open Cliffhanger"
          : "Resolution"
        : isClimax
          ? "Climax Twist"
          : `Development ${idx}`;

    const sceneTitle = isId
      ? `Adegan ${idx + 1}: ${beatRole}`
      : `Scene ${idx + 1}: ${beatRole}`;

    const primaryDraft = buildCharacterDraftDialogueLine({
      slug: leadSlug,
      role: "lead",
      beatRole: beatKind,
      language: project.dialogueLanguage,
      projectTitle: project.title,
      ideaSnippet: project.ideaPrompt,
      partnerOrLeadName: partnerName,
      partnerOrLeadSlug: partnerSlug,
    });
    const primaryLineBase = primaryDraft.text;
    const primaryLine = usedDraftDialogue.has(primaryLineBase.trim().toLowerCase())
      ? isId
        ? `${primaryLineBase} (Bagian ${idx + 1}: ${project.title.slice(0, 40)})`
        : `${primaryLineBase} (Beat ${idx + 1}: ${project.title.slice(0, 40)})`
      : primaryLineBase;
    usedDraftDialogue.add(primaryLine.trim().toLowerCase());

    const partnerDraft =
      partnerSlug && partnerName && dur >= 5
        ? buildCharacterDraftDialogueLine({
            slug: partnerSlug,
            role: "partner",
            beatRole: beatKind,
            language: project.dialogueLanguage,
            projectTitle: project.title,
            ideaSnippet: project.ideaPrompt,
            partnerOrLeadName: leadName,
            partnerOrLeadSlug: leadSlug,
          })
        : null;
    const rawPartnerLine = partnerDraft?.text ?? null;
    const partnerLine =
      rawPartnerLine && usedDraftDialogue.has(rawPartnerLine.trim().toLowerCase())
        ? isId
          ? `Betul, ${leadName}—di bagian ${idx + 1} tentang ${project.title.slice(0, 36)}, detail visualnya makin jelas.`
          : `Right, ${leadName}—in beat ${idx + 1} of ${project.title.slice(0, 36)}, the visual story comes into focus.`
        : rawPartnerLine;
    if (partnerLine) {
      usedDraftDialogue.add(partnerLine.trim().toLowerCase());
    }

    const firstEnd = partnerLine
      ? Math.min(dur * 0.48, Math.max(1.8, dur / 2 - 0.3))
      : Math.min(dur - 0.4, Math.max(2.2, dur * 0.72));

    const dialogueLines: StructuredStoryOutput["scenes"][number]["dialogueLines"] = [
      {
        id: `s${idx + 1}-l1`,
        speakerSlug: leadSlug,
        speakerName: leadName,
        text: primaryLine,
        startSec: 0.4,
        endSec: Math.round(firstEnd * 100) / 100,
        emotion: normalizeDialogueEmotion(primaryDraft.emotion).canonicalEmotion,
        pauseBeforeMs: 120,
        pauseAfterMs: 160,
        interruptionMode: "none",
        faceSafeZone: "bottom_safe",
      },
    ];

    if (partnerSlug && partnerName && partnerLine && partnerDraft) {
      const pStart = Math.min(dur - 1.2, Math.round((firstEnd + 0.25) * 100) / 100);
      const pEnd = Math.min(dur - 0.25, Math.max(pStart + 0.8, dur * 0.92));
      const partnerInterruptMode: "tight_turn" | "overlap_interrupt" =
        partnerSlug === "yuji" && leadSlug === "neoz"
          ? "overlap_interrupt"
          : "tight_turn";
      dialogueLines.push({
        id: `s${idx + 1}-l2`,
        speakerSlug: partnerSlug,
        speakerName: partnerName,
        text: partnerLine,
        startSec: pStart,
        endSec: Math.round(pEnd * 100) / 100,
        emotion: normalizeDialogueEmotion(partnerDraft.emotion).canonicalEmotion,
        pauseBeforeMs: partnerInterruptMode === "overlap_interrupt" ? 0 : 80,
        pauseAfterMs: 180,
        interruptionMode: partnerInterruptMode,
        faceSafeZone: "bottom_safe",
      });
    }

    const leadPartnerSlugs = sceneSlugs.filter((o) => o !== leadSlug);
    const leadActing = isMascotSlug(leadSlug)
      ? resolveCharacterActingDirection(leadSlug, {
          beatRole: beatKind,
          emotion: primaryDraft.emotion,
          hasPartner: leadPartnerSlugs.length > 0,
          partnerNames: leadPartnerSlugs.map(getCharacterDisplayName),
          partnerSlugs: leadPartnerSlugs,
          durationSeconds: dur,
        })
      : null;

    const characterAssignments: SceneCharacterAssignment[] = sceneSlugs.map(
      (slug, sIdx) => {
        const otherSlugs = sceneSlugs.filter((o) => o !== slug);
        const otherNames = otherSlugs.map(getCharacterDisplayName);
        const charEmotion =
          slug === leadSlug
            ? primaryDraft.emotion
            : slug === partnerSlug && partnerDraft
              ? partnerDraft.emotion
              : isClimax
                ? "intense"
                : "focused";
        const resolvedActing = isMascotSlug(slug)
          ? resolveCharacterActingDirection(slug, {
              beatRole: beatKind,
              emotion: charEmotion,
              hasPartner: otherNames.length > 0,
              partnerNames: otherNames,
              partnerSlugs: otherSlugs,
              durationSeconds: dur,
            })
          : null;
        return {
          characterSlug: slug,
          role:
            presenterSlugs.includes(slug as MascotSlug) && isFirst
              ? "presenter"
              : sIdx === 0
                ? "lead"
                : "supporting",
          actingNotes: resolvedActing
            ? resolvedActing.actingNotes
            : `${getCharacterDisplayName(slug)}: expressive reaction matching ${beatRole}`,
          interactionNotes:
            otherNames.length > 0
              ? `Active dialogue & eye-line exchange with ${otherNames.join(", ")}`
              : "Focused solo character beat",
        };
      }
    );

    const castSceneLabel = sceneSlugs.map(getCharacterDisplayName).join(" & ");
    const dynamicDraftShot = selectDynamicShotForClip({
      clipOrder: idx + 1,
      totalExpectedClips: chunks.length,
      beatRole: beatKind,
      characterCount: sceneSlugs.length,
      previousShotLabel: prevDraftShotLabel,
    });
    prevDraftShotLabel = dynamicDraftShot.shotLabel;
    const infoVisualTag = effectiveDraftInfoSelection
      ? ` [Informational Focus: ${effectiveDraftInfoSelection.primaryCategory}${
          effectiveDraftInfoSelection.supportingCategories.length > 0
            ? ` + ${effectiveDraftInfoSelection.supportingCategories.join("/")}`
            : ""
        }; Style: ${effectiveDraftInfoSelection.primaryPresentationStyle}${
          effectiveDraftInfoSelection.supportingPresentationStyle
            ? `+${effectiveDraftInfoSelection.supportingPresentationStyle}`
            : ""
        }]`
      : "";
    const styleVisualPrefix =
      project.contentType === "entertainment"
        ? "Violet Evergarden / Kyoto Animation-inspired elegant painterly 2D TV anime 24 FPS"
        : "Attack on Titan / Wit Studio-inspired dramatic cinematic 2D TV anime 24 FPS";

    return {
      sceneNumber: idx + 1,
      title: sceneTitle,
      durationSeconds: dur,
      environmentName: envName,
      promptVisual: `${styleVisualPrefix} (NO 3D CGI, NO photorealistic, NO hybrid 2D/3D, NO slideshow) for '${project.title}' (${beatRole}).${infoVisualTag} ${castSceneLabel} ${
        sceneSlugs.length > 1
          ? "step, turn, gesture, and exchange expressive looks dynamically"
          : "shifts posture, blinks, gestures expressively, and moves naturally"
      } inside ${envName} with hair and fabric catching directional wind/light. Shot: ${dynamicDraftShot.shotLabel} (${dynamicDraftShot.angleAndBlockingDirective}). Topic visual focus: ${project.ideaPrompt.slice(0, 220)}.${revisionNote}`,
      cameraDirection: effectiveDraftInfoSelection && draftStyleMeta
        ? `${dynamicDraftShot.shotType} (${dynamicDraftShot.cameraMovement}) [${dynamicDraftShot.shotLabel}] — ${draftStyleMeta.cinematographyCues.cameraDirective}`
        : `${dynamicDraftShot.shotType} (${dynamicDraftShot.cameraMovement}) [${dynamicDraftShot.shotLabel}] — ${draftArtDirection.cameraRule}`,
      actingDirection: {
        expression: leadActing
          ? `${leadName}: ${leadActing.expression}`
          : `${leadName} canonical aura (${leadAura})`,
        posture: leadActing
          ? sceneSlugs.length > 1
            ? `${leadActing.posture}; ${castSceneLabel} in natural eye-line & reactive staging`
            : `${leadActing.posture}; ${leadActing.gestures}`
          : sceneSlugs.length > 1
            ? `${castSceneLabel} engaged in natural eye-line & reactive staging`
            : isFirst
              ? "Composed arrival"
              : "Active expressive gesture",
        pacing: leadActing
          ? leadActing.pacing
          : `${dur}s continuous cinematic anime beat`,
      },
      dialogueLines,
      audioDirection: {
        mood: project.genres[0]?.toLowerCase() ?? "cinematic",
        bgmCue: `Dark cinematic anime underscore (${project.genres.join("/")})`,
        sfxCues: isFirst ? ["cinematic_whoosh"] : ["ambient_transition"],
        ambientCue: `${envName} subtle room/wind tone`,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        position: "bottom_safe",
        speakerStyled: false,
        notes: `Subtitles disabled by default (owner opt-in only; audio dialogue active for ${castSceneLabel})`,
      },
      continuityNotes: `Preserve ${castSceneLabel} canonical identity lock and ${envName} lighting from previous beat.`,
      characterSlugs: sceneSlugs,
      characterAssignments,
      inputMode: isFirst ? "images" : "input_reference",
      storyboards: [
        {
          panelOrder: 1,
          shotType: dynamicDraftShot.shotLabel,
          framingNotes: `${project.aspectRatio} dynamic anime rule-of-thirds, clean frame without burned-in subtitles`,
          actionDescription: `${castSceneLabel} moves expressively through ${beatRole.toLowerCase()} beat inside ${envName} (${dynamicDraftShot.angleAndBlockingDirective}).`,
        },
        {
          panelOrder: 2,
          shotType: "Close-Up Reaction",
          framingNotes: "Eyes on upper third, clear facial expression, natural blinking & lip-sync lighting",
          actionDescription: `${partnerName ?? leadName} turns with expressive reaction/dialogue and transitions smoothly toward next clip.`,
        },
      ],
    };
  });

  const researchSources = (params.verifiedSources ?? []).map((src) => ({
    title: src.title,
    sourceUrl: src.sourceUrl,
    publisher: src.publisher ?? "",
    summary: src.summary || `Owner-provided reference source for ${project.title}.`,
    keyFacts: src.keyFacts ?? [],
    verified: src.verified ?? true,
  }));

  const ensembleText =
    allCastNames.length === 1
      ? primaryLeadName
      : allCastNames.length === 2
        ? `${allCastNames[0]} dan ${allCastNames[1]}`
        : `${allCastNames.slice(0, -1).join(", ")}, dan ${allCastNames[allCastNames.length - 1]}`;
  const ensembleTextEn =
    allCastNames.length === 1
      ? primaryLeadName
      : allCastNames.length === 2
        ? `${allCastNames[0]} and ${allCastNames[1]}`
        : `${allCastNames.slice(0, -1).join(", ")}, and ${allCastNames[allCastNames.length - 1]}`;

  const raw: StructuredStoryOutput = {
    title: project.episodeTitle?.trim() || project.title,
    synopsis: `${project.ideaPrompt.trim()}${revisionNote}`.slice(0, 1180),
    hook:
      presenters.length > 0
        ? isId
          ? `Pembukaan langsung oleh presenter ${presenterNamesId} memperkenalkan premis '${project.title}'.`
          : `Immediate cold open hosted by ${presenterNamesEn} introducing '${project.title}'.`
        : isId
          ? `Pembukaan naratif langsung (tanpa presenter) bersama ${primaryLeadName} dalam premis '${project.title}'.`
          : `Direct narrative cold open (no presenter) with ${primaryLeadName} in '${project.title}'.`,
    storyOutline: `${project.ideaPrompt.trim()} (${chunks.length} scenes, ${project.targetDurationSeconds}s total, cast: ${allCastNames.join(", ")}, ${
      effectiveDraftInfoSelection
        ? `primaryCategory: ${effectiveDraftInfoSelection.primaryCategory}${
            effectiveDraftInfoSelection.supportingCategories.length > 0
              ? `, supportingCategories: [${effectiveDraftInfoSelection.supportingCategories.join(", ")}]`
              : ""
          }, presentationStyle: ${effectiveDraftInfoSelection.primaryPresentationStyle}${
            effectiveDraftInfoSelection.supportingPresentationStyle
              ? ` + ${effectiveDraftInfoSelection.supportingPresentationStyle}`
              : ""
          }`
        : `genres: ${project.genres.join(", ")}`
    }).${revisionNote}`,
    conflict: isId
      ? `Tantangan utama dari premis '${project.title}' menguji ${ensembleText}.`
      : `The core tension of '${project.title}' challenges ${ensembleTextEn}.`,
    plotTwist: isId
      ? "Titik balik pertengahan episode membuka perspektif baru sebelum klimaks."
      : "Mid-episode turning point reveals an unexpected perspective before the climax.",
    climax: isId
      ? allCastNames.length > 1
        ? `Puncak dramatis ${project.title} menyatukan ${ensembleText}.`
        : `Puncak dramatis ${project.title} menuntut keputusan terbesar dari ${primaryLeadName}.`
      : allCastNames.length > 1
        ? `The dramatic climax of ${project.title} brings ${ensembleTextEn} together.`
        : `The dramatic climax of ${project.title} puts ${primaryLeadName} to the ultimate test.`,
    ending:
      project.endingType === "open"
        ? isId
          ? "Ending terbuka yang menyiapkan kelanjutan langsung ke episode berikutnya."
          : "Open ending setting up direct continuity into the next episode."
        : isId
          ? "Ending tuntas yang menutup konflik utama episode ini dengan rapi."
          : "Complete resolution cleanly wrapping up this episode's core arc.",
    researchSources,
    newCharacters: [],
    environments: [
      {
        name: envName,
        architectureSpec: "Modern cinematic anime interior/rooftop with clean geometric depth",
        layoutSpec: "Foreground focal lane, midground cast blocking marks, wide skyline backdrop",
        propsSpec: "Subtle studio console / railing, atmospheric particles",
        lightingSpec: "High-contrast dark key with #E11D48 crimson and #F59E0B warm rim accents",
        colorPalette: "#090A0F obsidian, #17181F slate, #E11D48 crimson, #F59E0B gold",
        cameraOrientationRules: "Maintain 180-degree axis lock across sequential clips",
      },
    ],
    scenes,
  };

  return structuredStoryOutputSchema.parse(raw);
}

export interface GenerateStoryBundleResult {
  story: StructuredStoryOutput;
  generationSource: "deepseek" | "draft_template";
  strippedOfficialSlugs: string[];
  deepseekMeta: DeepSeekCompletionResult | null;
  billedCostUsd: number;
  fixedModel: FixedBrainModelIdentity;
  styleLock: PermanentAnimeStyleLock;
  styleValidation: StyleLockValidationReport;
  durationPlan: IntelligentDurationPlan;
  adaptiveStrategy: ResolvedAdaptiveBrainStrategy;
  scriptValidation?: ScriptQualityValidationReport | null;
  strictDuration?: StrictDurationEvaluation | null;
  ruleReport?: RuleEngineReport | null;
  multiLayerEvaluation?: MultiLayerEvaluationReport | null;
  resourceSummary?: ResourceLedgerSummary | null;
  researchPlan?: RiskAdaptiveResearchPlan | null;
  brainTrace?: ShaaAiBrainTrace | null;
}

/**
 * Generates a Zod-validated Stage 2–4 Creative Story & Storyboard bundle.
 * - `draft_template`: $0.00 deterministic offline preview blueprint (NEVER hits paid API).
 * - `live_deepseek`:
 *     * `brainMode: "multi_stage_ai_brain"` (production standard): executes full Single-Brain
 *       6-Mode SHAA AI Brain (Research -> Reasoning -> Writing -> Critic -> Director -> Learning)
 *       with Fixed Model Policy, Rule Engine, Memory/RAG, Strict Duration & Multi-Layer Evaluation.
 *     * `brainMode: "single_shot_legacy"`: single structured completion with Permanent Style Lock
 *       enforcement (preserved for legacy single-mock unit tests).
 */
export async function generateStructuredStoryBundle(params: {
  project: ProjectSummaryRecord;
  executionMode: "draft_template" | "live_deepseek";
  brainMode?: "multi_stage_ai_brain" | "single_shot_legacy";
  confirmDeepSeekCall?: boolean;
  revisionFeedback?: string;
  previousEpisodeSummaries?: string[];
  verifiedSources?: Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
    verified?: boolean;
  }>;
  autonomousResearch?: AutonomousResearchOutput | null;
  deepseekAdapter?: Pick<SumopodDeepSeekAdapter, "createStructuredJsonCompletion"> | null;
  memoryStore?: AdaptiveMemoryStore;
  knowledgeEngine?: KnowledgeEngine;
  learningEngine?: HybridLearningEngine;
}): Promise<GenerateStoryBundleResult> {
  const fixedModel = resolveFixedBrainModelIdentity();
  const styleLock = resolvePermanentStyleLockForProject(params.project);
  const adaptiveStrategy = resolveAdaptiveBrainStrategy(params.project);
  const durationPlan = buildIntelligentDurationPlan({
    targetDurationSeconds: params.project.targetDurationSeconds,
    language: params.project.dialogueLanguage,
    contentType: params.project.contentType,
    ideaPrompt: params.project.ideaPrompt,
    verifiedFactCount: params.autonomousResearch?.verifiedFacts.length ?? 0,
  });

  if (params.executionMode === "draft_template") {
    const draft = buildZeroCostDraftStoryTemplate({
      project: params.project,
      revisionFeedback: params.revisionFeedback,
      verifiedSources: params.verifiedSources,
    });
    const safeMainCast = Array.isArray(params.project.mainCastSlugs)
      ? params.project.mainCastSlugs
      : [];
    const fallbackSlug =
      params.project.presenterSlug ?? safeMainCast[0] ?? "neoz";
    const normalizedDraft = normalizeStorySceneDurations(
      draft,
      params.project.targetDurationSeconds,
      fallbackSlug
    );
    const enforcedDraft =
      safeMainCast.length > 0 ||
      params.project.presenterSlug ||
      (params.project.presenterSlugs && params.project.presenterSlugs.length > 0)
        ? enforceProjectCastDiscipline(normalizedDraft, {
            presenterSlug: params.project.presenterSlug,
            presenterSlugs: params.project.presenterSlugs ?? null,
            narratorSlug: params.project.narratorSlug ?? null,
            mainCastSlugs: safeMainCast,
          })
        : { story: normalizedDraft, correctedDisallowedSlugs: [] };
    const styleEnforced = enforcePermanentStyleLockOnStory(
      enforcedDraft.story,
      styleLock,
      { topicText: `${params.project.title} ${params.project.ideaPrompt}` }
    );
    return {
      story: styleEnforced.story,
      generationSource: "draft_template",
      strippedOfficialSlugs: [],
      deepseekMeta: null,
      billedCostUsd: 0,
      fixedModel,
      styleLock,
      styleValidation: styleEnforced.report,
      durationPlan,
      adaptiveStrategy,
      scriptValidation: null,
      strictDuration: null,
      ruleReport: null,
      multiLayerEvaluation: null,
      resourceSummary: null,
      researchPlan: null,
      brainTrace: null,
    };
  }

  if (!params.confirmDeepSeekCall) {
    throw new ProviderError({
      provider: "sumopod",
      code: "VALIDATION_ERROR",
      retryable: false,
      message:
        "Live Sumopod DeepSeek generation requires explicit owner confirmation (`confirmDeepSeekCall: true`). Use `draft_template` for $0.00 offline planning.",
    });
  }

  if (!params.deepseekAdapter) {
    throw new ProviderError({
      provider: "sumopod",
      code: "CONFIG_ERROR",
      retryable: false,
      message: "Sumopod DeepSeek adapter is not configured (DEEPSEEK_API_KEY missing).",
    });
  }

  if (params.brainMode === "multi_stage_ai_brain") {
    const brainRes = await runDeepSeekAiBrain({
      project: params.project,
      deepseekAdapter: params.deepseekAdapter,
      previousEpisodeSummaries: params.previousEpisodeSummaries,
      revisionFeedback: params.revisionFeedback,
      verifiedSources: params.verifiedSources,
      autonomousResearch: params.autonomousResearch,
      memoryStore: params.memoryStore,
      knowledgeEngine: params.knowledgeEngine,
      learningEngine: params.learningEngine,
      ownerAuthorizationConfirmed: Boolean(params.confirmDeepSeekCall),
    });
    return {
      story: brainRes.story,
      generationSource: "deepseek",
      strippedOfficialSlugs: brainRes.strippedOfficialSlugs,
      deepseekMeta: brainRes.deepseekMeta,
      billedCostUsd: brainRes.billedCostUsd,
      fixedModel: brainRes.fixedModel,
      styleLock: brainRes.styleLock,
      styleValidation: brainRes.styleValidation,
      durationPlan: brainRes.durationPlan,
      adaptiveStrategy: brainRes.adaptiveStrategy,
      scriptValidation: brainRes.scriptValidation,
      strictDuration: brainRes.strictDuration,
      ruleReport: brainRes.ruleReport,
      multiLayerEvaluation: brainRes.multiLayerEvaluation,
      resourceSummary: brainRes.resourceSummary,
      researchPlan: brainRes.researchPlan,
      brainTrace: brainRes.brainTrace,
    };
  }

  const messages = buildCreativeStoryMessages({
    project: params.project,
    previousEpisodeSummaries: params.previousEpisodeSummaries,
    revisionFeedback: params.revisionFeedback,
    verifiedSources: params.verifiedSources,
    autonomousResearch: params.autonomousResearch,
  });

  const { data, meta } = await params.deepseekAdapter.createStructuredJsonCompletion(
    {
      messages,
      temperature: 0.7,
      maxTokens: computeBrainStageMaxTokens({
        baseJsonTokens: 3_072,
        perSceneTokens: 320,
        sceneCount: durationPlan.sceneCount,
        reasoningHeadroom: 5_120,
        maxCeiling: 24_576,
      }),
      maxTruncationRetries: DEEPSEEK_OUTPUT_BUDGETS.maxTruncationRecoveryRetries,
      timeoutMs: AI_SOCKET_TIMEOUT_MS.deepseekBrainStage,
    },
    structuredStoryOutputSchema
  );

  const filteredChars = filterProtectedNewCharacters(data.newCharacters);
  const mergedSources =
    data.researchSources.length > 0
      ? data.researchSources
      : (params.verifiedSources ?? []).map((s) => ({
          title: s.title,
          sourceUrl: s.sourceUrl,
          publisher: s.publisher ?? "",
          summary: s.summary || `Verified source for ${params.project.title}`,
          keyFacts: s.keyFacts ?? [],
          verified: s.verified ?? true,
        }));

  const safeMainCastLive = Array.isArray(params.project.mainCastSlugs)
    ? params.project.mainCastSlugs
    : [];
  const fallbackSlug =
    params.project.presenterSlug ?? safeMainCastLive[0] ?? "neoz";
  const normalized = normalizeStorySceneDurations(
    {
      ...data,
      newCharacters: filteredChars.allowed,
      researchSources: mergedSources,
    },
    params.project.targetDurationSeconds,
    fallbackSlug
  );
  const enforced =
    safeMainCastLive.length > 0 ||
    params.project.presenterSlug ||
    (params.project.presenterSlugs && params.project.presenterSlugs.length > 0)
      ? enforceProjectCastDiscipline(normalized, {
          presenterSlug: params.project.presenterSlug,
          presenterSlugs: params.project.presenterSlugs ?? null,
          narratorSlug: params.project.narratorSlug ?? null,
          mainCastSlugs: safeMainCastLive,
        })
      : { story: normalized, correctedDisallowedSlugs: [] };
  const styleEnforced = enforcePermanentStyleLockOnStory(
    enforced.story,
    styleLock,
    { topicText: `${params.project.title} ${params.project.ideaPrompt}` }
  );

  return {
    story: styleEnforced.story,
    generationSource: "deepseek",
    strippedOfficialSlugs: filteredChars.strippedOfficialSlugs,
    deepseekMeta: meta,
    billedCostUsd: meta.usage.estimatedCostUsd,
    fixedModel,
    styleLock,
    styleValidation: styleEnforced.report,
    durationPlan,
    adaptiveStrategy,
    scriptValidation: null,
    strictDuration: null,
    ruleReport: null,
    multiLayerEvaluation: null,
    resourceSummary: null,
    researchPlan: null,
    brainTrace: null,
  };
}
