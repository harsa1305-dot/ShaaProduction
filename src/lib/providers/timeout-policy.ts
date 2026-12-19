/**
 * Unified SHAA Productions AI Timeout & Durable Execution Policy.
 *
 * Architecture:
 *   1. Layer 1 (Fluid Compute 300s): Every AI API route opts into Vercel Fluid Compute
 *      (`vercel.json` -> `fluid: true`) and exports `maxDuration = 300` (Hobby ceiling).
 *   2. Layer 2 (Single-Call Anti-Hang Socket Ceilings): Individual upstream provider calls
 *      use generous 120s–210s socket timeouts so legitimate slow reasoning, TTS, or 1080p MP4
 *      transfers are NEVER prematurely aborted at 25s/45s/60s, while still protecting against
 *      permanently frozen TCP sockets.
 *   3. Layer 3 (Zero-Timeout Multi-Stage Durable Execution): Multi-stage AI pipelines
 *      (SHAA AI Brain, Autonomous Research, Social Metadata, Batch Voice TTS, and existing
 *      Async Video MiniMax-H3 + Local FFmpeg Worker) run as durable step-by-step workflows
 *      backed by Supabase checkpoints + Vercel Workflow SDK, so total pipeline duration is
 *      unbounded with zero double-billing on retry.
 */

/** Vercel Fluid Compute Hobby maximum per-request function duration (seconds). */
export const SERVERLESS_AI_MAX_DURATION_SECONDS = 300 as const;

/** Safe per-request socket ceilings (ms) across all AI providers & media models. */
export const AI_SOCKET_TIMEOUT_MS = {
  /** Sumopod DeepSeek V4 Flash single chat completion (reasoning + JSON). */
  deepseekChat: 180_000,
  /** Individual SHAA AI Brain stage (Plan / Write / Critique / Revise / Direct / Repair). */
  deepseekBrainStage: 180_000,
  /** Single DeepSeek tool-calling turn inside Autonomous Web Research. */
  deepseekResearchTurn: 120_000,
  /** Final JSON synthesis call inside Autonomous Web Research. */
  deepseekResearchSynthesis: 150_000,
  /** Synchronous Autonomous Research total wall-clock budget (4 min under 5 min Fluid Compute). */
  deepseekResearchWallClock: 240_000,
  /** Maximum clamp accepted for caller-supplied synchronous research wall-clock budget. */
  deepseekResearchWallClockMax: 270_000,
  /** DeepSeek AI Brain Social Media Metadata package generation. */
  deepseekSocialMetadata: 180_000,
  /** Kiosapi.id (`xai/grok-tts`, legacy MiniMax Speech 2.8) & KiosAPI.com TTS synthesis. */
  voiceTtsSynthesize: 180_000,
  /** MiniMax-H3 async video job submission (KiosAPI.com & Kiosapi.id). */
  videoTaskSubmit: 120_000,
  /** MiniMax-H3 async video job status polling (KiosAPI.com & Kiosapi.id). */
  videoTaskPoll: 60_000,
  /** Downloading completed MP4 clip bytes from upstream provider (720p/1080p). */
  videoContentDownload: 210_000,
  /** KiosAPI.com image generation endpoint. */
  imageGeneration: 180_000,
  /** Lightweight provider health/connection verification. */
  providerVerify: 20_000,
} as const;

export type AiTimeoutOperation = keyof typeof AI_SOCKET_TIMEOUT_MS;
