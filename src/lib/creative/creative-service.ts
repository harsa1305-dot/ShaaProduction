import { getOfficialMascot, OFFICIAL_MASCOTS, type MascotSlug } from "@/lib/mascots/official-mascots";
import { splitDurationIntoDualProviderClips } from "@/lib/production/clip-planner";
import { ProviderError } from "@/lib/providers/errors";
import {
  buildStudioSystemPrefix,
  compactSeriesContinuity,
  type DeepSeekCompletionResult,
  type SumopodDeepSeekAdapter,
} from "@/lib/providers/sumopod-deepseek";
import {
  structuredStoryOutputSchema,
  type ProjectSummaryRecord,
  type StructuredStoryOutput,
} from "./types";

const OFFICIAL_MASCOT_SLUGS = new Set<string>(OFFICIAL_MASCOTS.map((m) => m.slug));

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
  targetDurationSeconds: number
): StructuredStoryOutput {
  const clampedScenes = story.scenes.map((scene, idx) => {
    const dur = Math.max(4, Math.min(12, Math.round(scene.durationSeconds)));
    const safeDialogue = scene.dialogueLines.map((line) => {
      const start = Math.max(0, Math.min(dur - 0.5, line.startSec));
      const end = Math.max(start + 0.3, Math.min(dur, line.endSec));
      return {
        ...line,
        speakerSlug: line.speakerSlug.trim().toLowerCase(),
        startSec: Math.round(start * 100) / 100,
        endSec: Math.round(end * 100) / 100,
      };
    });
    return {
      ...scene,
      sceneNumber: idx + 1,
      durationSeconds: dur,
      dialogueLines: safeDialogue,
    };
  });

  // Gently adjust last scene or split if caller generated a scene delta inside ±4s
  const currentTotal = clampedScenes.reduce((acc, s) => acc + s.durationSeconds, 0);
  const delta = targetDurationSeconds - currentTotal;
  if (delta !== 0 && clampedScenes.length > 0) {
    const last = clampedScenes[clampedScenes.length - 1]!;
    const adjusted = last.durationSeconds + delta;
    if (adjusted >= 4 && adjusted <= 12) {
      last.durationSeconds = adjusted;
    }
  }

  return { ...story, scenes: clampedScenes };
}

/**
 * Builds KV-prefix-cache-friendly system + user messages for Sumopod DeepSeek V4.1 Flash.
 */
export function buildCreativeStoryMessages(params: {
  project: ProjectSummaryRecord;
  previousEpisodeSummaries?: string[];
  revisionFeedback?: string;
  verifiedSources?: Array<{
    title: string;
    sourceUrl: string;
    publisher?: string;
    summary?: string;
    keyFacts?: string[];
  }>;
}): Array<{ role: "system" | "user"; content: string }> {
  const targetClips = splitDurationIntoDualProviderClips(
    params.project.targetDurationSeconds,
    params.project.targetDurationSeconds <= 60 ? 6 : 8
  );
  const presenter = getOfficialMascot(params.project.presenterSlug);
  const continuity = compactSeriesContinuity({
    seriesTitle: params.project.seriesTitle ?? params.project.title,
    genres: params.project.genres,
    endingType: params.project.endingType,
    dialogueLanguage: params.project.dialogueLanguage,
    previousEpisodeSummaries: params.previousEpisodeSummaries ?? [],
  });

  const taskDirective = [
    "Generate a complete, production-ready anime episode Creative Package as STRICT JSON matching the requested schema.",
    `Each scene durationSeconds MUST be an integer between 4 and 12 (recommended breakdown: [${targetClips.join(", ")}] seconds totaling ${params.project.targetDurationSeconds}s).`,
    "NEVER put neoz, vara, or yuji inside newCharacters — reference them strictly by slug ('neoz', 'vara', 'yuji') using their official canonical designs.",
    params.project.contentType === "informational"
      ? "INFORMATIONAL MODE: Base factual claims ONLY on verified sources provided by the owner. NEVER fabricate URLs or unverified citations."
      : "ENTERTAINMENT MODE: Craft compelling hook, conflict, plot twist, emotional climax, and satisfying ending.",
    `ALL dialogue lines MUST be written strictly in ${params.project.dialogueLanguage === "id" ? "natural Indonesian (Bahasa Indonesia)" : "natural English"}.`,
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

  const userPrompt = [
    continuity,
    `Project Title: ${params.project.title}`,
    `Episode: ${params.project.episodeNumber ?? 1}${params.project.episodeTitle ? ` — ${params.project.episodeTitle}` : ""}`,
    `Content Type: ${params.project.contentType} | Platform: ${params.project.platform}`,
    `Aspect Ratio: ${params.project.aspectRatio} | Export Resolution: ${params.project.targetResolution} @ 24 FPS`,
    `Target Duration: ${params.project.targetDurationSeconds}s (${targetClips.length} scenes recommended: ${targetClips.join("+")}s)`,
    `Locked Presenter Mascot: ${presenter.name} (${presenter.slug})`,
    `Owner Idea Prompt:\n${params.project.ideaPrompt}`,
    sourcesText,
    revisionText,
    "",
    "Return ONLY a JSON object with keys: title, synopsis, hook, storyOutline, conflict, plotTwist, climax, ending, researchSources[], newCharacters[], environments[], scenes[] (each with sceneNumber, title, durationSeconds 4..12, environmentName, promptVisual, cameraDirection, actingDirection{expression,posture,pacing}, dialogueLines[{id,speakerSlug,speakerName,text,startSec,endSec,emotion,faceSafeZone}], audioDirection{mood,bgmCue,sfxCues[],ambientCue,nativeAudioEnabled}, subtitleDirection{position,speakerStyled,notes}, continuityNotes, characterSlugs[], inputMode, storyboards[{panelOrder,shotType,framingNotes,actionDescription}]).",
  ].join("\n");

  return [
    { role: "system", content: buildStudioSystemPrefix(taskDirective) },
    { role: "user", content: userPrompt },
  ];
}

/**
 * Generates a $0.00 deterministic structured blueprint derived strictly from the owner's
 * project prompt & settings (clearly marked `generationSource: "draft_template"` — NEVER
 * claimed as live DeepSeek AI output!). Useful for offline/zero-cost Stage 2–7 testing.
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
  const presenter = getOfficialMascot(project.presenterSlug);
  const castOrder: MascotSlug[] = [
    project.presenterSlug,
    ...(["neoz", "vara", "yuji"] as MascotSlug[]).filter((s) => s !== project.presenterSlug),
  ];

  const envName =
    project.contentType === "informational"
      ? "SHAA Dark Observatory Studio"
      : "Neon Rooftop Overlook";

  const revisionNote = params.revisionFeedback?.trim()
    ? ` [Revision note: ${params.revisionFeedback.trim()}]`
    : "";

  const scenes: StructuredStoryOutput["scenes"] = chunks.map((dur, idx) => {
    const speakerSlug = castOrder[idx % castOrder.length]!;
    const speaker = getOfficialMascot(speakerSlug);
    const beatRole =
      idx === 0
        ? "Hook"
        : idx === chunks.length - 1
          ? project.endingType === "open"
            ? "Open Cliffhanger"
            : "Resolution"
          : idx === Math.floor(chunks.length / 2)
            ? "Climax Twist"
            : `Development ${idx}`;

    const sceneTitle = isId
      ? `Adegan ${idx + 1}: ${beatRole}`
      : `Scene ${idx + 1}: ${beatRole}`;

    const lineText = isId
      ? idx === 0
        ? `${project.title} — mari kita lihat apa yang sebenarnya terjadi di sini.`
        : idx === chunks.length - 1
          ? project.endingType === "open"
            ? "Ini baru permulaan... babak berikutnya menunggu kita."
            : "Semuanya akhirnya terjawab dengan jelas."
          : `Fokus pada inti cerita: ${project.ideaPrompt.slice(0, 90)}.`
      : idx === 0
        ? `${project.title} — let's uncover what is really happening here.`
        : idx === chunks.length - 1
          ? project.endingType === "open"
            ? "This is only the beginning... the next chapter awaits."
            : "Everything finally clicks into place."
          : `Stay focused on the core beat: ${project.ideaPrompt.slice(0, 90)}.`;

    return {
      sceneNumber: idx + 1,
      title: sceneTitle,
      durationSeconds: dur,
      environmentName: envName,
      promptVisual: `24 FPS cinematic anime frame for '${project.title}' (${beatRole}). ${speaker.name} acts expressively in ${envName}. Prompt basis: ${project.ideaPrompt.slice(0, 260)}.${revisionNote}`,
      cameraDirection:
        idx === 0
          ? "Slow cinematic establishing push-in, shallow depth of field"
          : idx % 2 === 1
            ? "Medium over-the-shoulder two-shot with subtle handheld motion"
            : "Dynamic dramatic pan with rim lighting highlight",
      actingDirection: {
        expression: `${speaker.name} canonical aura (${speaker.tagline.en})`,
        posture: idx === 0 ? "Composed arrival" : "Active expressive gesture",
        pacing: `${dur}s continuous cinematic anime beat`,
      },
      dialogueLines: [
        {
          id: `s${idx + 1}-l1`,
          speakerSlug,
          speakerName: speaker.name,
          text: lineText,
          startSec: 0.6,
          endSec: Math.min(dur - 0.4, Math.max(2.2, dur * 0.72)),
          emotion: idx === Math.floor(chunks.length / 2) ? "intense" : "focused",
          faceSafeZone: "bottom_safe",
        },
      ],
      audioDirection: {
        mood: project.genres[0]?.toLowerCase() ?? "cinematic",
        bgmCue: `Dark cinematic anime underscore (${project.genres.join("/")})`,
        sfxCues: idx === 0 ? ["cinematic_whoosh"] : ["ambient_transition"],
        ambientCue: `${envName} subtle room/wind tone`,
        nativeAudioEnabled: true,
      },
      subtitleDirection: {
        position: "bottom_safe",
        speakerStyled: true,
        notes: `Speaker-coded .ass style (${speaker.name})`,
      },
      continuityNotes: `Preserve ${speaker.name} canonical design and ${envName} lighting from previous beat.`,
      characterSlugs:
        idx === 0 ? [presenter.slug] : [...new Set([presenter.slug, speakerSlug])],
      inputMode: idx === 0 ? "images" : "input_reference",
      storyboards: [
        {
          panelOrder: 1,
          shotType: idx === 0 ? "Wide Establishing" : "Medium Shot",
          framingNotes: `${project.aspectRatio} rule-of-thirds, headroom safe for subtitles`,
          actionDescription: `${speaker.name} initiates ${beatRole.toLowerCase()} beat inside ${envName}.`,
        },
        {
          panelOrder: 2,
          shotType: "Close-Up Reaction",
          framingNotes: "Eyes on upper third, clear lip/face lighting",
          actionDescription: `${speaker.name} delivers key dialogue and transitions toward next clip.`,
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

  const raw: StructuredStoryOutput = {
    title: project.episodeTitle?.trim() || project.title,
    synopsis: `${project.ideaPrompt.trim()}${revisionNote}`.slice(0, 1180),
    hook: isId
      ? `Pembukaan langsung oleh ${presenter.name} memperkenalkan premis '${project.title}'.`
      : `Immediate cold open led by ${presenter.name} introducing '${project.title}'.`,
    storyOutline: `${project.ideaPrompt.trim()} (${chunks.length} scenes, ${project.targetDurationSeconds}s total, ${project.genres.join(", ")}).${revisionNote}`,
    conflict: isId
      ? `Tantangan utama dari premis '${project.title}' menguji ${presenter.name} dan tim SHAA.`
      : `The core tension of '${project.title}' challenges ${presenter.name} and the SHAA cast.`,
    plotTwist: isId
      ? "Titik balik pertengahan episode membuka perspektif baru sebelum klimaks."
      : "Mid-episode turning point reveals an unexpected perspective before the climax.",
    climax: isId
      ? `Puncak dramatis ${project.title} menyatukan Neoz, Vara, dan Yuji.`
      : `The dramatic climax of ${project.title} brings Neoz, Vara, and Yuji together.`,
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
        layoutSpec: "Foreground focal lane, midground presenter mark, wide skyline backdrop",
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
}

/**
 * Generates a Zod-validated Stage 2–4 Creative Story & Storyboard bundle.
 * - `draft_template`: $0.00 deterministic blueprint (NEVER hits paid API).
 * - `live_deepseek`: calls Sumopod DeepSeek V4.1 Flash (`createStructuredJsonCompletion`)
 *   and strictly validates output against `structuredStoryOutputSchema`.
 */
export async function generateStructuredStoryBundle(params: {
  project: ProjectSummaryRecord;
  executionMode: "draft_template" | "live_deepseek";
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
  deepseekAdapter?: Pick<SumopodDeepSeekAdapter, "createStructuredJsonCompletion"> | null;
}): Promise<GenerateStoryBundleResult> {
  if (params.executionMode === "draft_template") {
    const draft = buildZeroCostDraftStoryTemplate({
      project: params.project,
      revisionFeedback: params.revisionFeedback,
      verifiedSources: params.verifiedSources,
    });
    return {
      story: normalizeStorySceneDurations(draft, params.project.targetDurationSeconds),
      generationSource: "draft_template",
      strippedOfficialSlugs: [],
      deepseekMeta: null,
      billedCostUsd: 0,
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

  const messages = buildCreativeStoryMessages({
    project: params.project,
    previousEpisodeSummaries: params.previousEpisodeSummaries,
    revisionFeedback: params.revisionFeedback,
    verifiedSources: params.verifiedSources,
  });

  const { data, meta } = await params.deepseekAdapter.createStructuredJsonCompletion(
    {
      messages,
      temperature: 0.7,
      maxTokens: 4096,
      timeoutMs: 90_000,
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

  const normalized = normalizeStorySceneDurations(
    {
      ...data,
      newCharacters: filteredChars.allowed,
      researchSources: mergedSources,
    },
    params.project.targetDurationSeconds
  );

  return {
    story: normalized,
    generationSource: "deepseek",
    strippedOfficialSlugs: filteredChars.strippedOfficialSlugs,
    deepseekMeta: meta,
    billedCostUsd: meta.usage.estimatedCostUsd,
  };
}
