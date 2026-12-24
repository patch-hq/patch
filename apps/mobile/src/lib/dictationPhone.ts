// The phone's own recogniser (spec/07 § Dictation engines): its words are the
// transcript, and nothing leaves the phone except tidy-up. With tidy-up on, each
// finished segment's audio — everything captured since the previous segment
// ended — is uploaded for Whisper and its text swapped in, while the recogniser
// carries on with the next one.

import * as FileSystem from 'expo-file-system/legacy';
import type { SurfaceFailure } from '@patch/wire';
import { api } from '../api/rest';
import {
  LIVE_FINISH_TIMEOUT_MS,
  createCapture,
  withTimeout,
  writeWav,
  type DictationHandle,
} from './dictationCapture';
import { startPhoneSpeech, type PhoneSpeechSession } from './phoneSpeech';

interface Segment {
  raw: string;
  tidied?: string;
}

const ignore = (): undefined => undefined;

export function startPhoneDictation(
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onPreviewError: (message: string) => void,
  tidy: boolean,
  onFrame?: (pcm: Int16Array) => void,
): DictationHandle {
  let finished = false;
  let closed = false;
  let failure: string | null = null;
  let speech: PhoneSpeechSession | null = null;
  let restart: Promise<void> | null = null;
  const segments: Segment[] = [];
  let current = '';
  const tidying: Promise<void>[] = [];
  let tidyReported = false;
  let ended = false;
  let endSession = ignore;
  const sessionEnded = new Promise<void>((resolve) => {
    endSession = () => {
      ended = true;
      resolve();
    };
  });
  const capture = createCapture((message) => fail(message), onFrame);

  const text = (): string =>
    [...segments.map((s) => s.tidied ?? s.raw), current].filter((t) => t.length > 0).join(' ');
  const show = (): void => {
    if (failure === null) onPartial(text());
  };
  function keepCurrent(): void {
    if (current.length === 0) return;
    segments.push({ raw: current.trim() });
    current = '';
    if (tidy) capture.cut();
  }

  function fail(message: string): void {
    if (failure !== null) return;
    failure = message;
    closed = true;
    endSession();
    void speech?.cancel().catch(ignore);
    void capture.stop(false);
    if (!finished) onError(message);
  }

  function tidyUp(segment: Segment, pcm: Int16Array): void {
    tidying.push(
      (async (): Promise<void> => {
        const uri = await writeWav(pcm, `tidy-${segments.length}`);
        try {
          const { transcript } = await api.voiceTranscribe(
            { name: 'dictation.wav', source: { uri, mimeType: 'audio/wav' } },
            { engine: 'whisper' },
          );
          const t = transcript.trim();
          if (t.length > 0) {
            segment.tidied = t;
            show();
          }
        } finally {
          void FileSystem.deleteAsync(uri, { idempotent: true }).catch(ignore);
        }
      })().catch((e: Error) => {
        if (tidyReported || failure !== null) return;
        tidyReported = true;
        onPreviewError(`tidying up with Whisper failed (${e.message}); the phone's words stand`);
      }),
    );
  }

  // The recogniser ends a session by itself after about a minute. Only a
  // gesture may end dictation (spec/07 § 4), so an `end` nobody asked for
  // opens a fresh session on the same mic tap; the words so far are kept.
  function listen(): Promise<PhoneSpeechSession> {
    return startPhoneSpeech((ev) => {
      if (ev.type === 'partial') {
        current = ev.text ?? '';
        show();
      } else if (ev.type === 'segment') {
        const raw = (ev.text ?? '').trim();
        current = '';
        const audio = tidy ? capture.cut() : null;
        if (raw.length > 0) {
          const segment: Segment = { raw };
          segments.push(segment);
          if (audio && audio.length > 0) tidyUp(segment, audio);
        }
        show();
      } else if (ev.type === 'end') {
        if (finished || closed) {
          endSession();
          return;
        }
        keepCurrent();
        restart = listen().then(
          (next) => {
            if (closed) void next.cancel().catch(ignore);
            else speech = next;
          },
          (e: Error) => fail(`the phone's recogniser could not restart: ${e.message}`),
        );
      } else if (ev.type === 'error') {
        fail(`the phone's recogniser failed: ${ev.message ?? 'unknown error'}`);
      }
    });
  }

  const started = (async (): Promise<void> => {
    try {
      // The recogniser must be listening to the tap before the mic feeds it.
      speech = await listen();
      if (closed) void speech.cancel().catch(ignore);
      else await capture.open();
    } catch (e) {
      fail(`dictation setup failed: ${(e as Error).message}`);
    }
  })();

  return {
    async finish(send) {
      if (finished) return { kind: 'discarded' };
      finished = true;
      const reported = failure !== null;
      await started;
      await restart;
      await capture.stop(send);
      if (!send || reported || !speech) {
        closed = true;
        void speech?.cancel().catch(ignore);
        return { kind: 'discarded' };
      }
      if (!ended) void speech.stop();
      await withTimeout(sessionEnded, LIVE_FINISH_TIMEOUT_MS, "the phone's recogniser");
      if (failure !== null) {
        // Keep what was heard (and say why it stopped) instead of dropping it.
        const heard = text().trim();
        if (heard.length > 0) return { kind: 'partial', text: heard, reason: failure };
        throw new Error(failure);
      }
      keepCurrent();
      await Promise.all(tidying);
      closed = true;
      return capture.outcome(text());
    },
  };
}
