// Composer live-dictation (spec/07 § "Dictation into the composer"): picks the
// engine that makes the words. The engines are built on `dictationCapture`
// (mic, PCM, WAV) and `dictationSocket` (the host audio socket); see their
// headers for the rules that keep a note from being lost or auto-sent.

import { failureText, type SurfaceFailure } from '@patch/wire';
import { emitAppEvent } from './appEvents';
import { devLog } from './devLog';
import type { DictationHandle } from './dictationCapture';
import { startPhoneDictation } from './dictationPhone';
import { startStreamDictation } from './dictationStream';
import { startWhisperDictation } from './dictationWhisper';

export {
  LIVE_FINISH_TIMEOUT_MS,
  MIN_UTTERANCE_MS,
  STOP_MIC_TIMEOUT_MS,
  __resetDictationAudio,
  warmDictation,
  type DictationHandle,
  type DictationOutcome,
} from './dictationCapture';
export { transcribeReading } from './dictationWhisper';

/**
 * Which way a dictation makes its words (spec/07 § Dictation engines):
 *   whisper — the recording so far is re-read by the dictation engine for a
 *             preview, and the whole clip is uploaded on finish.
 *   stream  — `deepgram`, `elevenlabs` or `host`: the host streams it, the live words ARE the
 *             transcript, and finishing asks the host for them.
 *   phone   — the phone's own recogniser hears the mic tap; its words are the
 *             transcript, nothing leaves the phone except tidy-up.
 */
export type DictationEngine = 'whisper' | 'stream' | 'phone';

export interface DictationOptions {
  engine?: DictationEngine;
  /** Phone engine: read each finished phrase again with Whisper, as it goes. */
  tidy?: boolean;
  /** Stream engines: the live words have stopped (why); the recording goes on and is read at the stop. */
  onLiveLost?: (notice: string | null) => void;
  /** Every frame of the microphone as it is captured, for the recording kept on the device. */
  onFrame?: (pcm: Int16Array) => void;
}

/**
 * Start a dictation session. `onPartial` receives the live/interim words;
 * `onError` a genuine failure of the dictation itself; `onPreviewError` a
 * failure of something that only decorates it (see each engine).
 */
export function startDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onPreviewError: (message: string) => void,
  options: DictationOptions = {},
): DictationHandle {
  devLog('dictation', 'start', { engine: options.engine ?? 'whisper' });
  emitAppEvent({ type: 'dictation.started', engine: options.engine ?? 'whisper' });
  const logged = (failure: SurfaceFailure): void => {
    const detail = failureText(failure);
    devLog('dictation', 'failed', { message: detail }, 'error');
    emitAppEvent({ type: 'dictation.failed', detail });
    onError(failure);
  };
  if (options.engine === 'stream')
    return startStreamDictation(
      chatId,
      onPartial,
      logged,
      (notice) => {
        if (notice !== null) devLog('dictation', 'live words stopped', { notice }, 'warn');
        options.onLiveLost?.(notice);
      },
      options.onFrame,
    );
  if (options.engine === 'phone')
    return startPhoneDictation(
      onPartial,
      logged,
      onPreviewError,
      options.tidy === true,
      options.onFrame,
    );
  return startWhisperDictation(chatId, onPartial, logged, onPreviewError, options.onFrame);
}
