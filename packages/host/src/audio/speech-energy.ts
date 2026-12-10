// speech-energy — whether a captured utterance held enough real speech to be worth
// transcribing. The VAD opens an utterance on a blip (a click, a breath, a chair),
// and Whisper turns such audio into "Thank you." Counted in 30 ms frames of the
// 16 kHz PCM the session buffers.

const FRAME = 480;
/** A frame is speech-like above this RMS (int16 units, about -40 dBFS). */
export const FRAME_RMS_MIN = 300;
/** An utterance needs at least this many speech-like frames (240 ms)... */
export const SPEECH_FRAMES_MIN = 8;

export interface SpeechEnergy {
  ok: boolean;
  speechFrames: number;
  totalFrames: number;
}

export function hasSpeechEnergy(pcm: Int16Array): SpeechEnergy {
  let speechFrames = 0;
  let totalFrames = 0;
  for (let off = 0; off < pcm.length; off += FRAME) {
    const end = Math.min(off + FRAME, pcm.length);
    let sumSq = 0;
    for (let i = off; i < end; i++) sumSq += pcm[i]! * pcm[i]!;
    totalFrames += 1;
    if (Math.sqrt(sumSq / (end - off)) >= FRAME_RMS_MIN) speechFrames += 1;
  }
  return { ok: speechFrames >= SPEECH_FRAMES_MIN, speechFrames, totalFrames };
}
