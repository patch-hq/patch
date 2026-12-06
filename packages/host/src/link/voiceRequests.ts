import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { pcmFromWav, type TurnDetector } from '../audio/smartTurn.js';
import { UnsupportedClipFormatError } from '../audio/whisper.js';
import { pickDictationTranscriber, type DictationTranscribers } from '../audio/hosted-stt.js';
import { type DictationEngine } from '@patch/wire/audio';

export async function handleVoiceNoteTranscribe(
  event: import('@patch/wire').PatchVoiceNoteTranscribeRequestEvent,
  transcribers: DictationTranscribers | undefined,
  engine: DictationEngine,
  sender: (e: WireEvent) => void,
  logger: Logger,
): Promise<void> {
  if (!transcribers) {
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: {
        code: 'internal',
        message: 'host audio stack not ready — whisper backend unavailable',
      },
    });
    return;
  }
  let audio: Buffer;
  try {
    audio = Buffer.from(event.audioBase64, 'base64');
    /* v8 ignore start -- same reasoning as handleAttachmentStore's identical
     * Defensive catch: `Buffer.from(str, 'base64')` only throws for non-string input, which the wire schema rules out. */
  } catch (err) {
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'internal', message: `bad base64 audio: ${(err as Error).message}` },
    });
    return;
  }
  /* v8 ignore stop */
  // The surface's chosen engine reads the clip; Deepgram without a key is refused, not sent to Whisper.
  if ((event.engine ?? engine) === 'local') {
    // Parakeet on this computer is run by the desktop app, never by a host.
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: {
        code: 'transcription_failed',
        message:
          'Dictation is set to Parakeet on this computer, which only runs in the desktop app. Switch Dictation to another engine in Settings → Dictation.',
      },
    });
    return;
  }
  const picked = pickDictationTranscriber(event.engine ?? engine, transcribers);
  if (!picked.ok) {
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'voice_key_missing', message: picked.message },
    });
    return;
  }
  const whisper = picked.whisper;
  if (audio.byteLength === 0) {
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'transcription_failed', message: 'empty audio clip' },
    });
    return;
  }
  try {
    const transcript = await transcribeWithRetry(
      () => whisper.transcribeClip(audio, event.format),
      logger,
    );
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: true,
      transcript,
    });
  } catch (err) {
    const code =
      err instanceof UnsupportedClipFormatError ? 'unsupported_format' : 'transcription_failed';
    logger.warn(
      { err: (err as Error).message, format: event.format, code },
      'patch.voice_note.transcribe_request: transcription failed',
    );
    sender({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}

/** Waits before each retry of a request that never reached the engine. */
export const TRANSCRIBE_RETRY_DELAYS_MS = [400, 1200];

/**
 * A request that failed before the engine answered (the connection dropped,
 * DNS blipped): nothing was transcribed or billed, so the same engine is asked
 * again. An answer from the engine, even a refusal, is never retried.
 */
export function isConnectionFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { cause?: { code?: unknown } }).cause?.code;
  return (
    (err instanceof TypeError && err.message === 'fetch failed') ||
    (typeof code === 'string' &&
      [
        'ECONNRESET',
        'ETIMEDOUT',
        'ENOTFOUND',
        'EAI_AGAIN',
        'ECONNREFUSED',
        'UND_ERR_SOCKET',
      ].includes(code))
  );
}

export async function transcribeWithRetry(
  run: () => Promise<string>,
  logger: Logger,
  delays: readonly number[] = TRANSCRIBE_RETRY_DELAYS_MS,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const wait = delays[attempt];
      if (wait === undefined || !isConnectionFailure(err)) throw err;
      logger.warn(
        { err: (err as Error).message, attempt: attempt + 1 },
        'patch.voice_note.transcribe_request: connection failed, asking again',
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

export class TurnModelUnavailableError extends Error {}

/** Smart Turn's end-of-turn probability for the clip so far; failures are answered with a reason. */
export async function handleTurnCheck(
  event: import('@patch/wire').PatchVoiceTurnCheckRequestEvent,
  loadDetector: () => Promise<TurnDetector>,
  sender: (e: WireEvent) => void,
  logger: Logger,
): Promise<void> {
  const fail = (
    code: 'unsupported_format' | 'model_unavailable' | 'internal',
    message: string,
  ): void => {
    logger.warn({ code, err: message }, 'patch.voice.turn_check_request: failed');
    sender({
      type: 'patch.voice.turn_check_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message },
    });
  };
  let pcm: Int16Array;
  try {
    pcm = pcmFromWav(Buffer.from(event.audioBase64, 'base64'));
  } catch (err) {
    fail('unsupported_format', (err as Error).message);
    return;
  }
  let detector: TurnDetector;
  try {
    detector = await loadDetector();
  } catch (err) {
    fail('model_unavailable', (err as Error).message);
    return;
  }
  try {
    const probability = Math.min(1, Math.max(0, await detector.probability(pcm)));
    sender({
      type: 'patch.voice.turn_check_response',
      requestId: event.requestId,
      ok: true,
      probability,
    });
  } catch (err) {
    fail('internal', (err as Error).message);
  }
}
