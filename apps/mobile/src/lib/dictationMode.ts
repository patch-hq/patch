// Dictation mode on the phone (spec/07 § Dictation mode): long-press the
// composer mic → Keep dictating, and it stays open. The native mic tap keeps
// running; each time the speaker finishes — Smart Turn, asked at every short
// pause, says so, or a long silence does — the speech so far is cut out as one
// utterance, transcribed through the same `POST /api/voice/transcribe` the
// composer's tap-dictation uses, and handed to `onText` (the composer sends
// it). Not a call: nothing speaks back, and interim words show while speaking.
//
// Utterances are transcribed strictly in order. Every failure reaches `onError`.

import * as FileSystem from 'expo-file-system/legacy';
import { createDictationSegmenter } from '@patch/wire/dictation-segmenter';
import type { DirectVad } from '@patch/wire/direct-call-runtime';
import { directCallModule, nativeVad } from './directCall';
import { api } from '../api/rest';
import { startMicCapture, stopMicCapture } from './voiceMic';
import { startDictationPreview, type DictationPreview } from './dictationPreview';
import { writeWav } from './dictationCapture';
import { TURN_CHECK_PAUSE_MS, TURN_COMPLETE } from '@patch/wire/smart-turn';

interface DictationModeCallbacks {
  /** A finished utterance's text, non-empty and trimmed. */
  onText(text: string): void;
  /** Utterances waiting on a transcript. */
  onBusy(pending: number): void;
  /** Interim words of the utterance being spoken; '' once it ends. */
  onPartial?(text: string): void;
  onError(message: string): void;
  /** The microphone is gone: nothing more is heard, and what was said up to then still comes through `onText`. */
  onMicLost(): void;
}

export interface DictationModeHandle {
  /** Close the mic. Speech not yet cut into an utterance is dropped. */
  stop(): Promise<void>;
}

export interface DictationModeOptions {
  /**
   * The speech settings: `silenceMs` is dictation's own end of an utterance
   * (`dictationPauseSeconds`); `threshold` and `minSpeechMs` are the direct
   * call's (`directCallVadThreshold`, `directCallMinSpeechMs`).
   */
  segmenter: { silenceMs: number; threshold?: number; minSpeechMs?: number };
  /** Test seam: Silero VAD on this phone (the one a direct call runs). */
  vad?: () => DirectVad;
  /** Ask Smart Turn at each short pause whether the speaker has finished. */
  turnDetection?: boolean;
  /** Live-transcript session for the chat; without it there is no interim text. */
  chatId?: string;
  /** Test seam: substitute the preview session opener. */
  previewFactory?: typeof startDictationPreview;
}

export function startDictationMode(
  cb: DictationModeCallbacks,
  options: DictationModeOptions,
): DictationModeHandle {
  // Silero VAD decides what is speech: the same native model a direct call runs.
  // Dictation needs it, so a phone without it fails the dictation, naming it.
  let vad: DirectVad;
  try {
    if (options.vad) vad = options.vad();
    else {
      const mod = directCallModule();
      if (!mod) throw new Error('Silero VAD runs on Android');
      vad = nativeVad(mod);
    }
  } catch (e) {
    queueMicrotask(() => cb.onError(`dictation setup failed: ${(e as Error).message}`));
    return { stop: async () => undefined };
  }
  const segmenter = createDictationSegmenter({
    vad,
    ...options.segmenter,
    ...(options.turnDetection
      ? {
          pauseMs: TURN_CHECK_PAUSE_MS,
          onPause: (pcm: Int16Array, seq: number): void => {
            turnCheck(pcm).then(
              (probability) => {
                if (stopped || probability < TURN_COMPLETE) return;
                const utterance = segmenter.cut(seq);
                if (utterance) enqueue(utterance);
              },
              (e: Error) => {
                if (!stopped) cb.onError(`voice turn check failed: ${e.message}`);
              },
            );
          },
        }
      : {}),
    onUtterance: (utterance) => enqueue(utterance),
    onSpeechStart: (pcm) => {
      if (stopped || options.chatId === undefined || previewDead) return;
      const mine: DictationPreview = (options.previewFactory ?? startDictationPreview)(
        options.chatId,
        (text) => {
          if (!stopped && preview === mine) cb.onPartial?.(text);
        },
        (m) => {
          // The connection dropped (a server restart does this). The dead
          // session must not stay in the slot, or no live transcript would ever
          // open again for the rest of the dictation. It is not reopened
          // mid-utterance either — that would hammer a server that is still
          // coming back — but the next utterance gets a fresh one.
          if (preview === mine) {
            preview = null;
            previewDead = true;
            mine.stop();
            cb.onPartial?.('');
          }
          // Optional: each utterance is uploaded whole (spec/07 § Dictation mode).
          console.error(`[patch-voice] no live words: ${m}`);
        },
      );
      preview = mine;
      mine.push(pcm);
    },
    onSpeechAudio: (window) => {
      if (!stopped) preview?.push(window);
    },
    onSpeechEnd: () => {
      closePreview();
      previewDead = false;
    },
    onError: (e) => {
      if (!stopped) cb.onError(`dictation: ${e.message}`);
    },
  });
  let stopped = false;
  let micStarted = false;
  /** The microphone has been let go already; another recording may have it by now. */
  let lost = false;
  let pending = 0;
  let chain: Promise<void> = Promise.resolve();
  let preview: DictationPreview | null = null;
  // The preview for the utterance being spoken died; wait for the next one.
  let previewDead = false;

  function closePreview(): void {
    if (!preview) return;
    preview.stop();
    preview = null;
    cb.onPartial?.('');
  }

  async function transcribe(pcm: Int16Array): Promise<string> {
    const uri = await writeWav(pcm, 'dictation-mode');
    const { transcript } = await api.voiceTranscribe({
      name: 'dictation.wav',
      source: { uri, mimeType: 'audio/wav' },
    });
    return transcript.trim();
  }

  async function turnCheck(pcm: Int16Array): Promise<number> {
    const uri = await writeWav(pcm, 'turn-check');
    try {
      return (
        await api.voiceTurnCheck({ name: 'turn.wav', source: { uri, mimeType: 'audio/wav' } })
      ).probability;
    } finally {
      // A clip per pause would pile up in the cache; a failed delete is only
      // worth a log line, not a toast.
      void FileSystem.deleteAsync(uri, { idempotent: true }).catch((e: Error) =>
        console.warn(`[patch-voice] turn-check clip not deleted: ${e.message}`),
      );
    }
  }

  function enqueue(pcm: Int16Array): void {
    pending++;
    cb.onBusy(pending);
    chain = chain.then(async () => {
      try {
        const text = await transcribe(pcm);
        if (!stopped && text) {
          cb.onText(text);
        }
      } catch (e) {
        if (!stopped) cb.onError(`voice transcription failed: ${(e as Error).message}`);
      } finally {
        pending--;
        if (!stopped) cb.onBusy(pending);
      }
    });
  }

  function micLost(message: string): void {
    if (stopped || lost) return;
    lost = true;
    cb.onError(message);
    cb.onMicLost();
    void stopMicCapture().catch(() => undefined);
    void segmenter.flush().then((utterance) => {
      if (utterance && !stopped) enqueue(utterance);
    });
  }

  void (async () => {
    try {
      await startMicCapture(
        (pcm) => {
          if (!stopped) segmenter.push(pcm);
        },
        (message) => micLost(`dictation mic failed: ${message}`),
      );
      micStarted = true;
      if (stopped) await stopMicCapture().catch(() => undefined);
    } catch (e) {
      micLost(`dictation setup failed: ${(e as Error).message}`);
    }
  })();

  return {
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      closePreview();
      if (micStarted && !lost) await stopMicCapture().catch(() => undefined);
    },
  };
}
