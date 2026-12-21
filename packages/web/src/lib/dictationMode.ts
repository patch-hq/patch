// Dictation mode (spec/07 § Dictation mode): the composer's mic left open.
// The user keeps talking; each time they finish — Smart Turn, asked at every
// short pause, says so, or a long silence does — what they said is transcribed
// and handed to `onText` (the composer sends it), then the mic carries on
// listening for the next thing. It is not a call — no agent
// speaks back — it is dictation that does not need a button press per message.
//
// One microphone capture for the whole session (`startRecording`), tapped via
// its PCM feed and cut into utterances by the shared segmenter, where Silero VAD
// (the model a direct call uses, with the same settings) decides what is speech. Utterances are
// transcribed strictly in order so two quick messages cannot arrive swapped.
// Every failure goes to `onError`; nothing is swallowed.

import { ApiError } from '../api/rest.js';
import { createDictationSegmenter } from '@patch/wire/dictation-segmenter';
import type { DirectVad } from '@patch/wire/direct-call-runtime';
import { SILERO_VAD_LABEL } from '@patch/wire/silero-vad';
import { loadSileroVad } from './direct/sileroVad.js';
import { pcm16ToWavBlob } from './pcmWav.js';
import { startRecording, type VoiceRecording } from './voiceRecorder.js';
import type { DictationPreview, DictationPreviewCallbacks } from './dictationPreview.js';
import { TURN_CHECK_PAUSE_MS, TURN_COMPLETE } from '@patch/wire/smart-turn';

export interface DictationModeDeps {
  recorderFactory?: () => Promise<VoiceRecording>;
  transcribe: (clip: Blob) => Promise<{ transcript: string }>;
  /**
   * Has the speaker finished? Asked at each short pause; without it only the
   * segmenter's long silence ends an utterance.
   */
  turnCheck?: (clip: Blob) => Promise<{ probability: number }>;
  /**
   * The speech settings: `silenceMs` is dictation's own end of an utterance
   * (`dictationPauseSeconds`); `threshold` and `minSpeechMs` are the direct
   * call's (`directCallVadThreshold`, `directCallMinSpeechMs`).
   */
  segmenter: { silenceMs: number; threshold?: number; minSpeechMs?: number };
  /** Silero VAD on this device; absent: the page's own, loaded from the server. */
  vad?: () => Promise<DirectVad>;
  /**
   * Opens a live-transcript session for one utterance (spec/07 § Dictation
   * mode). Called when speech starts; stopped when the utterance is cut or
   * dropped. Without it there is no interim text.
   */
  openPreview?: (callbacks: DictationPreviewCallbacks) => DictationPreview;
}

export interface DictationModeCallbacks {
  /** A finished utterance's text, non-empty and trimmed. */
  onText(text: string): void;
  /** Capture is running (true) / the user has gone quiet and a transcript is pending (busy). */
  onBusy(pending: number): void;
  /** Interim words of the utterance being spoken; '' once it ends. */
  onPartial?(text: string): void;
  /** Smoothing-free mic level 0..1, once per audio buffer. */
  onLevel?(level: number): void;
  onError(message: string): void;
}

export interface DictationMode {
  /** Resolves once the microphone is open; rejects if it could not be. */
  ready: Promise<void>;
  /** Close the mic and keep what was said: speech not yet cut is sent, and utterances still being transcribed still land. */
  stop(): void;
  /** Close the mic and drop everything not yet delivered. */
  cancel(): void;
}

export function startDictationMode(
  deps: DictationModeDeps,
  cb: DictationModeCallbacks,
): DictationMode {
  const turnCheck = deps.turnCheck;
  // Silero VAD decides what is speech, so until it has loaded every window waits
  // on the load itself: a model that will not load is reported naming Silero VAD.
  const vadLoad = (deps.vad ?? loadSileroVad)();
  vadLoad.catch(() => undefined);
  const vad: DirectVad = {
    label: SILERO_VAD_LABEL,
    probability: async (window) => (await vadLoad).probability(window),
    reset: () =>
      void vadLoad.then(
        (v) => v.reset(),
        () => undefined,
      ),
    close: () =>
      void vadLoad.then(
        (v) => v.close?.(),
        () => undefined,
      ),
  };
  const segmenter = createDictationSegmenter({
    vad,
    ...deps.segmenter,
    ...(turnCheck
      ? {
          pauseMs: TURN_CHECK_PAUSE_MS,
          onPause: (pcm: Int16Array, seq: number): void => {
            turnCheck(pcm16ToWavBlob(pcm)).then(
              ({ probability }) => {
                if (stopped || probability < TURN_COMPLETE) return;
                const utterance = segmenter.cut(seq);
                if (utterance) enqueue(utterance);
              },
              (e: Error) => {
                if (!stopped)
                  cb.onError(
                    `voice turn check failed: ${(e instanceof ApiError ? e.detail : null) ?? e.message}`,
                  );
              },
            );
          },
        }
      : {}),
    onUtterance: (utterance) => {
      if (!cancelled) enqueue(utterance);
    },
    onSpeechStart: (pcm) => {
      if (stopped || !deps.openPreview) return;
      preview = deps.openPreview({
        onPartial: (text) => {
          if (!stopped && preview) cb.onPartial?.(text);
        },
        // Optional: each utterance is uploaded whole (spec/07 § Dictation mode).
        onPreviewError: (m) => console.error(`[patch-voice] no live words: ${m}`),
      });
      preview.push(pcm);
    },
    onSpeechAudio: (window) => {
      if (!stopped) preview?.push(window);
    },
    onSpeechEnd: closePreview,
    onError: (e) => {
      if (!stopped) cb.onError(`voice dictation: ${e.message}`);
    },
  });
  let stopped = false; // mic closed: no more input
  let cancelled = false; // nothing more is delivered
  let rec: VoiceRecording | null = null;
  let pending = 0;
  let chain: Promise<void> = Promise.resolve();
  let preview: DictationPreview | null = null;

  function closePreview(): void {
    if (!preview) return;
    preview.stop();
    preview = null;
    cb.onPartial?.('');
  }

  function enqueue(pcm: Int16Array): void {
    pending++;
    cb.onBusy(pending);
    chain = chain.then(async () => {
      try {
        const { transcript } = await deps.transcribe(pcm16ToWavBlob(pcm));
        const text = transcript.trim();
        if (!cancelled && text) {
          cb.onText(text);
        }
      } catch (e) {
        if (!cancelled) cb.onError(`voice transcription failed: ${(e as Error).message}`);
      } finally {
        pending--;
        if (!cancelled) cb.onBusy(pending);
      }
    });
  }

  const ready = (async (): Promise<void> => {
    const r = await (deps.recorderFactory ?? startRecording)();
    if (stopped) {
      r.cancel();
      return;
    }
    rec = r;
    r.onLevel((level) => {
      if (!stopped) cb.onLevel?.(level);
    });
    r.onPcm((pcm) => {
      if (!stopped) segmenter.push(pcm);
    });
  })();

  function closeMic(): void {
    stopped = true;
    closePreview();
    rec?.cancel();
    rec = null;
  }

  return {
    ready,
    stop(): void {
      if (stopped) return;
      // The windows still waiting on the model are judged before the rest is sent.
      closeMic();
      void segmenter
        .flush()
        .then((rest) => {
          if (rest && !cancelled) enqueue(rest);
        })
        .finally(() => vad.close?.());
    },
    cancel(): void {
      cancelled = true;
      if (!stopped) {
        closeMic();
        void segmenter.flush().finally(() => vad.close?.());
      }
    },
  };
}
