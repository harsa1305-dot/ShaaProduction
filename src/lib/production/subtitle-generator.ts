import { ProviderError } from "@/lib/providers/errors";
import type {
  DialogueCueInput,
  PlannedClipSpec,
  ProductionAspectRatio,
  ProductionLanguage,
} from "./types";

export interface AssSubtitleCue {
  id: string;
  speakerSlug: string;
  speakerName: string;
  styleName: "Neoz" | "Vara" | "Yuji" | "Narrator" | "NPC";
  startSec: number;
  endSec: number;
  text: string;
  faceSafeZone: "bottom_safe" | "lower_occupied";
}

export interface GeneratedAssSubtitle {
  format: "ass";
  language: ProductionLanguage;
  aspectRatio: ProductionAspectRatio;
  playResX: number;
  playResY: number;
  stylePreset: "shaa_anime_default";
  cueCount: number;
  cues: AssSubtitleCue[];
  content: string;
  byteLength: number;
  suggestedStorageBucket: "subtitles";
  suggestedStoragePath: string;
}

/**
 * Formats seconds into SubStation Alpha v4+ timestamp: `H:MM:SS.cc` (centiseconds).
 */
export function formatAssTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalCs = Math.round(safe * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/**
 * Escapes user/dialogue text safely for ASS dialogue lines (prevents override tag injection).
 */
export function escapeAssDialogueText(raw: string): string {
  return raw
    .replace(/\r?\n/g, "\\N")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .trim();
}

function resolveSpeakerStyle(speakerSlug: string): AssSubtitleCue["styleName"] {
  const s = speakerSlug.trim().toLowerCase();
  if (s === "neoz") return "Neoz";
  if (s === "vara") return "Vara";
  if (s === "yuji") return "Yuji";
  if (s === "narrator" || s === "narator") return "Narrator";
  return "NPC";
}

/**
 * Converts HTML `#RRGGBB` to ASS `&H00BBGGRR` color syntax.
 */
export function hexToAssColor(hex: string, alphaHex = "00"): string {
  const clean = hex.replace(/^#/, "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `&H${alphaHex}FFFFFF`;
  }
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

/**
 * Flattens per-clip dialogue cues into episode-global absolute subtitle cues.
 */
export function extractGlobalSubtitleCuesFromClips(
  clips: Array<Pick<PlannedClipSpec, "startOffsetSeconds" | "durationSeconds" | "dialogueCues">>,
  language: ProductionLanguage
): DialogueCueInput[] {
  const out: DialogueCueInput[] = [];
  for (const clip of clips) {
    for (const cue of clip.dialogueCues) {
      if (cue.language !== language) continue;
      const absStart = Math.round((clip.startOffsetSeconds + Math.max(0, cue.startSec)) * 100) / 100;
      const clampedEnd = Math.min(
        clip.durationSeconds,
        Math.max(cue.startSec + 0.3, cue.endSec)
      );
      const absEnd = Math.round((clip.startOffsetSeconds + clampedEnd) * 100) / 100;
      out.push({
        ...cue,
        startSec: absStart,
        endSec: Math.max(absStart + 0.25, absEnd),
      });
    }
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Generates an animated, speaker-aware anime subtitle file in ASS v4+ format (`.ass`).
 *
 * Features:
 *   - Supports Indonesian (`id`) and English (`en`).
 *   - Speaker-aware outline colors honoring SHAA mascots (Neoz purple, Vara pink, Yuji yellow).
 *   - Anime typography with crisp dark outline + soft drop shadow + subtle `\fad(100,120)`.
 *   - Face-safe positioning: bottom safe margin (extra high for 9:16 TikTok/Shorts UI overlay)
 *     and automatic top-safe `\an8` override when `faceSafeZone === "lower_occupied"`.
 */
export function generateAnimeAssSubtitle(params: {
  ownerId: string;
  runId: string;
  title: string;
  language: ProductionLanguage;
  aspectRatio: ProductionAspectRatio;
  cues: DialogueCueInput[];
  fontName?: string;
  includeSpeakerPrefix?: boolean;
}): GeneratedAssSubtitle {
  const ownerId = params.ownerId.trim();
  const runId = params.runId.trim();
  if (!ownerId || !runId) {
    throw new ProviderError({
      provider: "supabase",
      code: "VALIDATION_ERROR",
      retryable: false,
      message: "ownerId and runId are required to generate subtitle storage paths.",
    });
  }

  const isVertical = params.aspectRatio === "9:16";
  const playResX = isVertical ? 1080 : 1920;
  const playResY = isVertical ? 1920 : 1080;
  const fontName = (params.fontName ?? "Noto Sans").replace(/[,:\r\n]/g, "").trim() || "Noto Sans";
  const fontSize = isVertical ? 54 : 58;
  const marginH = isVertical ? 76 : 120;
  // Keeps subtitles clear of bottom character framing AND TikTok/Shorts overlays on 9:16
  const marginV = isVertical ? 260 : 64;
  const topSafeMarginV = isVertical ? 180 : 54;
  const outline = isVertical ? 3.8 : 4.0;
  const shadow = 2.0;

  const white = hexToAssColor("#FFFFFF", "00");
  const narratorText = hexToAssColor("#FDE68A", "00");
  const secondaryHighlight = hexToAssColor("#F59E0B", "00");
  const shadowBack = hexToAssColor("#090A0F", "64");

  // Speaker-coded crisp dark-tinted borders keeping pure white legible core text
  const neozOutline = hexToAssColor("#4C1D95", "00"); // Deep Neoz purple
  const varaOutline = hexToAssColor("#9D174D", "00"); // Deep Vara pink
  const yujiOutline = hexToAssColor("#92400E", "00"); // Deep Yuji amber/yellow
  const neutralOutline = hexToAssColor("#111827", "00");

  const styles = [
    `Style: Neoz,${fontName},${fontSize},${white},${secondaryHighlight},${neozOutline},${shadowBack},-1,0,0,0,100,100,0.4,0,1,${outline},${shadow},2,${marginH},${marginH},${marginV},1`,
    `Style: Vara,${fontName},${fontSize},${white},${secondaryHighlight},${varaOutline},${shadowBack},-1,0,0,0,100,100,0.4,0,1,${outline},${shadow},2,${marginH},${marginH},${marginV},1`,
    `Style: Yuji,${fontName},${fontSize},${white},${secondaryHighlight},${yujiOutline},${shadowBack},-1,0,0,0,100,100,0.4,0,1,${outline},${shadow},2,${marginH},${marginH},${marginV},1`,
    `Style: Narrator,${fontName},${fontSize - 4},${narratorText},${secondaryHighlight},${neutralOutline},${shadowBack},0,-1,0,0,100,100,0.3,0,1,${outline - 0.5},${shadow},8,${marginH},${marginH},${topSafeMarginV},1`,
    `Style: NPC,${fontName},${fontSize - 2},${white},${secondaryHighlight},${neutralOutline},${shadowBack},0,0,0,0,100,100,0.2,0,1,${outline - 0.5},${shadow},2,${marginH},${marginH},${marginV},1`,
  ];

  const normalizedCues: AssSubtitleCue[] = [...params.cues]
    .filter((c) => c.text.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec)
    .map((cue) => {
      const startSec = Math.max(0, cue.startSec);
      const endSec = Math.max(startSec + 0.25, cue.endSec);
      return {
        id: cue.id,
        speakerSlug: cue.speakerSlug.trim().toLowerCase(),
        speakerName: cue.speakerName.trim() || cue.speakerSlug,
        styleName: resolveSpeakerStyle(cue.speakerSlug),
        startSec,
        endSec,
        text: cue.text.trim(),
        faceSafeZone: cue.faceSafeZone ?? "bottom_safe",
      };
    });

  const dialogueLines = normalizedCues.map((cue) => {
    const startTs = formatAssTimestamp(cue.startSec);
    const endTs = formatAssTimestamp(cue.endSec);
    const escapedText = escapeAssDialogueText(cue.text);
    const prefix =
      params.includeSpeakerPrefix && cue.styleName !== "Narrator"
        ? `{\\b1}${escapeAssDialogueText(cue.speakerName)}:{\\b0} `
        : "";

    // Move line to top-safe band if lower frame contains character face
    const overrideTags =
      cue.faceSafeZone === "lower_occupied" && cue.styleName !== "Narrator"
        ? `{\\an8\\fad(100,120)}`
        : `{\\fad(100,120)}`;
    const mv = cue.faceSafeZone === "lower_occupied" ? topSafeMarginV : 0;

    return `Dialogue: 0,${startTs},${endTs},${cue.styleName},${cue.speakerName.replace(/,/g, "")},0,0,${mv},,${overrideTags}${prefix}${escapedText}`;
  });

  const safeTitle = params.title.replace(/[\r\n]/g, " ").trim() || "SHAA Productions Episode";
  const content = [
    "[Script Info]",
    `; Generated by SHAA Productions Anime Subtitle Engine (${params.language.toUpperCase()})`,
    `Title: ${safeTitle}`,
    "ScriptType: v4.00+",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    `Language: ${params.language}`,
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...styles,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...dialogueLines,
    "",
  ].join("\n");

  const safeRunSegment = runId.replace(/[^A-Za-z0-9_-]/g, "");
  const suggestedStoragePath = `${ownerId}/runs/${safeRunSegment}/subtitles-${params.language}.ass`;

  return {
    format: "ass",
    language: params.language,
    aspectRatio: params.aspectRatio,
    playResX,
    playResY,
    stylePreset: "shaa_anime_default",
    cueCount: normalizedCues.length,
    cues: normalizedCues,
    content,
    byteLength: Buffer.byteLength(content, "utf8"),
    suggestedStorageBucket: "subtitles",
    suggestedStoragePath,
  };
}
