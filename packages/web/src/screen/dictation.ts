// Dictating into a chat from the screen (spec/07 § Dictation into the composer,
// § Dictation engines). The microphone is recorded once; the account's engine
// for this device reads it, live words streaming back as it goes; Send puts the
// words into the chat as a message. Nothing is sent but by Send.

import { requirePreferences } from '@patch/client';
import { sendMessage } from '../lib/outbox.js';
import { DictationEngineSchema, type DictationEngine } from '@patch/wire/audio';
import { api } from '../api/rest.js';
import { ownDictationEngine } from '../lib/ownDictation.js';
import { startDictationPreview } from '../lib/dictationPreview.js';
import { startRecording, type VoiceRecording } from '../lib/voiceRecorder.js';

/** Engines whose words arrive live, so the live session is the transcript. */
const STREAMING: readonly DictationEngine[] = ['deepgram', 'elevenlabs', 'host'];

export interface Dictation {
  /** Stop listening and say what was heard. */
  finish(): Promise<string>;
  /** Drop it: nothing is transcribed or sent. */
  cancel(): void;
}

export interface DictationHooks {
  onPartial(text: string): void;
  onError(message: string): void;
}

/**
 * Open the microphone and the live leg. Resolves once the microphone is on, and
 * rejects when it is refused. An engine this page cannot run is refused by name,
 * never read by another one.
 */
export async function startDictation(
  chatId: string,
  hooks: DictationHooks,
  /** A recording already running, whose audio so far is part of this dictation. */
  running?: VoiceRecording,
): Promise<Dictation> {
  const engine = ownDictationEngine(requirePreferences());
  if (engine === 'local') {
    throw new Error(
      'Parakeet on this computer runs in the desktop app. Choose another engine for this screen in Settings → Dictation.',
    );
  }
  if (!DictationEngineSchema.isKnown(engine)) {
    throw new Error(
      `Dictation is set to ${engine}, which this version of the app does not know. Update the app to use it.`,
    );
  }
  const rec: VoiceRecording = running ?? (await startRecording());
  const streaming = STREAMING.includes(engine);
  const preview = startDictationPreview(chatId, {
    onPartial: hooks.onPartial,
    // Live words are optional beside the recording unless the stream is the transcript.
    onPreviewError: streaming
      ? hooks.onError
      : (m) => console.error(`[patch-voice] no live words: ${m}`),
  });
  rec.onPcm((pcm) => preview.push(pcm));
  return {
    async finish() {
      try {
        const clip = await rec.stop();
        if (streaming) return (await preview.finish()).trim();
        return (await api.voiceTranscribe({ name: 'voice.wav', source: clip })).transcript.trim();
      } finally {
        preview.stop();
      }
    },
    cancel() {
      rec.cancel();
      preview.stop();
    },
  };
}

/** Put dictated words into the chat as a message. Empty words are an error, not a send. */
export function sendDictation(chatId: string, text: string, extra: { spoken?: true } = {}): void {
  if (text === '') throw new Error('Nothing was heard, so nothing was sent.');
  void sendMessage(chatId, text, [], extra);
}
