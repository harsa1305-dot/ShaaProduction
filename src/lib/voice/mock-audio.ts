/**
 * Generates a tiny, valid playable PCM WAV preview buffer (zero external API cost)
 * strictly for Phase 2 UI/Audio-Player mock preview mode while paid voice generation is locked.
 * Distinct pitch signatures help visually & audibly distinguish Neoz / Vara / Yuji previews.
 */
export function generateMockPreviewAudioWav(params: {
  characterSlug: string;
  voiceId: string;
  durationSeconds?: number;
}): { bytes: Uint8Array; contentType: "audio/wav"; durationSeconds: number } {
  const sampleRate = 16_000;
  const durationSeconds = Math.min(2.5, Math.max(0.6, params.durationSeconds ?? 1.2));
  const numSamples = Math.floor(sampleRate * durationSeconds);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  // Standard RIFF/WAVE header
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  // Subtle base pitch per character so preview chimes feel distinct
  const baseFreq =
    params.characterSlug === "neoz"
      ? 196
      : params.characterSlug === "vara"
        ? 392
        : params.characterSlug === "yuji"
          ? 293.66
          : 261.63;

  // Tiny deterministic offset per voiceId
  const voiceOffset =
    Array.from(params.voiceId).reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 45;
  const freq = baseFreq + voiceOffset;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const envelope = Math.min(1, t / 0.08) * Math.min(1, (durationSeconds - t) / 0.15);
    const wave =
      0.65 * Math.sin(2 * Math.PI * freq * t) +
      0.35 * Math.sin(2 * Math.PI * (freq * 1.5) * t);
    const sample = Math.max(-1, Math.min(1, wave * envelope * 0.22));
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  return {
    bytes: new Uint8Array(buffer),
    contentType: "audio/wav",
    durationSeconds,
  };
}
