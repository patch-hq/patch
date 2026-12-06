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
     * catch above: Buffer.from(str, 'base64') never throws for malformed
     * base64 content, only for a non-string argument, which `audioBase64:
     * string` rules out at the wire boundary. Defensive NO FALLBACK net, not
     * a coverage gap. */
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
  // spec/07 § Dictation engines: the engine chosen for the uploading surface
  // reads the clip. Deepgram with no key on this host is refused, not quietly
  // transcribed by Whisper instead (NO SILENT FALLBACK). A tidy-up pass asks
  // for Whisper by name: that IS the engine it chose.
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
    const transcript = await whisper.transcribeClip(audio, event.format);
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

export class TurnModelUnavailableError extends Error {}

/**
 * Dictation mode's end-of-turn check (spec/07 § Dictation mode): the clip so
 * far → Smart Turn's probability that the speaker has finished. Every failure
 * is answered with its reason; nothing is dropped.
 */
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
