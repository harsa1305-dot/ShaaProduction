import type { NextRequest } from "next/server";
import { handleProductionVoiceSynthesize } from "@/lib/voice/production-tts-handler";

/**
 * Owner-only Production TTS synthesis endpoint (`POST /api/production/voice/synthesize`).
 * Exclusively uses Kiosapi.id (`minimax/speech-2.8-turbo` / `minimax/speech-2.8-hd`),
 * strictly fails closed while `PAID_VOICE_GENERATION_ENABLED === false`, and persists
 * verified MP3 voice tracks into private Storage (`audio`) + `public.audio_assets`.
 */
export async function POST(request: NextRequest) {
  return handleProductionVoiceSynthesize(request);
}
