// What every dictation engine shares: the microphone, the PCM it produced, and
// the WAV a clip is uploaded as (spec/07 § Dictation into the composer).
//
// TIMING: the permission check is NOT on the press path. The composer's hold
// gesture only fires after 350ms, so a check there lost the user's first words
// every time. `warmDictation()` resolves it ahead of the gesture and caches the
// result, which leaves `startMicCapture` as the only thing between the press
// and the first frame: `Capture.open` calls it synchronously when warm. Warming
// is not a bypass: a denied permission or missing native module still reaches
// `onFail`.

import * as FileSystem from 'expo-file-system/legacy';
import type { SurfaceFailure } from '@patch/wire';
import type { Reading } from '@patch/wire/recording-pieces';
import { getRecordingPermissionsAsync } from 'expo-audio';
import { ensurePermission } from './permissionGate';
import { startMicCapture, stopMicCapture } from './voiceMic';
import { encodePcm16Wav, encodeBase64, mergePcmChunks } from './pcmWav';

export const SAMPLE_RATE = 16000;

/**
 * Shortest clip worth uploading. Native frames are 40ms, so a stab at the mic
 * button yields one or two of them; Whisper answers those with an empty string
 * and the user is left with no feedback at all.
 */
export const MIN_UTTERANCE_MS = 300;

/**
 * A native mic that never confirms its stop would leave the composer stuck;
 * this bounds that local step only. The upload has no clock: it waits for the
 * link (the request layer holds it).
 */
export const STOP_MIC_TIMEOUT_MS = 5_000;

/** How long a live engine may take to hand over its last words after a stop. */
export const LIVE_FINISH_TIMEOUT_MS = 15_000;

/**
 * Why an outcome UNION rather than `string | null`: a dictation that produces
 * no text has different causes and the user needs to be told which one
 * happened. Collapsing them loses the only information that distinguishes a
 * broken microphone from a mumble.
 */
export type DictationOutcome =
  /** The recognised text, already trimmed and guaranteed non-empty. */
  | { kind: 'text'; text: string }
  /** `finish(false)`, or a second `finish()` — nothing to report. */
  | { kind: 'discarded' }
  /** Not one PCM frame arrived: capture never started before the gesture ended. */
  | { kind: 'no-audio' }
  /** Audio arrived but under `MIN_UTTERANCE_MS`; not uploaded. */
  | { kind: 'too-short'; ms: number }
  /** Uploaded, and the transcript came back empty. */
  | { kind: 'no-speech' }
  /**
   * The recogniser failed while finishing, but these words were heard before it
   * did. Kept so the message isn't lost: the composer puts them in the draft
   * (editable, retry by dictating again) and says why it failed.
   */
  | { kind: 'partial'; text: string; reason: SurfaceFailure }
  /**
   * The recording could not be read. It is kept in `reading`, which knows which of its pieces were
   * read, so Try again reads only what is left — the spoken message is never thrown away with the error.
   */
  | { kind: 'failed'; reading: Reading; reason: string; cause: unknown };

export interface DictationHandle {
  /**
   * Stop capture. `send=true` hands back the words (or why there are none);
   * `send=false` discards. Idempotent: a second call resolves `discarded`.
   */
  finish(send: boolean): Promise<DictationOutcome>;
}

export function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

// Only a SUCCESS is cached: a denial must be re-requestable, since the user can
// grant it in Settings and come straight back.
let audioReady = false;
let audioReadyInFlight: Promise<void> | null = null;
let warmInFlight: Promise<void> | null = null;

/** Test seam: drop the cached audio-plane state so a test starts from cold. */
export function __resetDictationAudio(): void {
  audioReady = false;
  audioReadyInFlight = null;
  warmInFlight = null;
}

/** Prompt for mic permission if needed. */
function prepareAudio(): Promise<void> {
  if (audioReady) return Promise.resolve();
  if (audioReadyInFlight) return audioReadyInFlight;
  const run = (async (): Promise<void> => {
    if (!(await ensurePermission('microphone'))) throw new Error('mic permission denied');
    audioReady = true;
  })();
  audioReadyInFlight = run;
  run.catch(() => {
    if (audioReadyInFlight === run) audioReadyInFlight = null;
  });
  return run;
}

/**
 * Warm the audio plane ahead of any gesture. Deliberately never prompts — it
 * reads the CURRENT grant, because this runs when a chat merely opens and an OS
 * permission dialog there would be unprovoked. If the grant isn't there yet the
 * audio plane stays cold and the press path prompts (and surfaces a denial).
 */
export async function warmDictation(): Promise<void> {
  if (audioReady || audioReadyInFlight) return;
  if (warmInFlight) return warmInFlight;
  const run = (async (): Promise<void> => {
    const perm = await getRecordingPermissionsAsync();
    if (!perm.granted) return;
    audioReady = true;
  })();
  warmInFlight = run;
  try {
    await run;
  } finally {
    warmInFlight = null;
  }
}

/** Write `pcm` to the cache as a WAV and return its uri. */
export async function writeWav(pcm: Int16Array, name: string): Promise<string> {
  const dir = FileSystem.cacheDirectory;
  if (!dir) throw new Error('no cache directory available');
  const uri = `${dir}${name}-${Date.now()}.wav`;
  await FileSystem.writeAsStringAsync(uri, encodeBase64(encodePcm16Wav(pcm, SAMPLE_RATE)), {
    encoding: FileSystem.EncodingType.Base64,
  });
  return uri;
}

export interface Capture {
  /** Every frame captured so far, in order — the source of truth for the clip. */
  readonly chunks: readonly Int16Array[];
  /** Start the mic. Resolves true once it is open; failures go to `onFail`, never reject. */
  open(): Promise<boolean>;
  /** Hand `sink` everything captured so far, then every frame as it arrives. */
  attach(sink: (pcm: Int16Array) => void): void;
  /** The audio captured since the previous `cut`. */
  cut(): Int16Array;
  /** Close the mic, even if it is still opening. `strict` surfaces a failed or timed-out stop. */
  stop(strict: boolean): Promise<void>;
  /** The stopped clip as PCM worth transcribing, or the outcome that says why not. */
  clip(): Int16Array | DictationOutcome;
  /** The outcome for `text` heard over this clip. */
  outcome(text: string): DictationOutcome;
}

/**
 * `onFail` is told, with the sentence to show, when the mic could not start or died. `onFrame` hears every
 * frame as it is captured: the recording's copy on the device is written from it.
 */
export function createCapture(
  onFail: (message: string) => void,
  onFrame?: (pcm: Int16Array) => void,
): Capture {
  const chunks: Int16Array[] = [];
  let sink: ((pcm: Int16Array) => void) | null = null;
  let cutFrom = 0;
  let closed = false;
  let opened: Promise<boolean> = Promise.resolve(false);
  let micStarting: Promise<boolean> = Promise.resolve(false);
  let stopping: Promise<void> | null = null;

  return {
    chunks,
    open() {
      opened = (async () => {
        if (!audioReady) {
          await prepareAudio();
          if (closed) return false;
        }
        const start = startMicCapture(
          (pcm) => {
            chunks.push(pcm);
            onFrame?.(pcm);
            sink?.(pcm);
          },
          (m) => onFail(`dictation mic failed: ${m}`),
        );
        micStarting = start.then(
          () => true,
          () => false,
        );
        await start;
        return true;
      })().catch((e: Error) => {
        onFail(`dictation setup failed: ${e.message}`);
        return false;
      });
      return opened;
    },
    attach(next) {
      sink = next;
      for (const pcm of chunks) next(pcm);
    },
    cut() {
      const pcm = mergePcmChunks(chunks.slice(cutFrom));
      cutFrom = chunks.length;
      return pcm;
    },
    stop(strict) {
      closed = true;
      // Waits for a mic that is mid-start, never for a permission dialog: that
      // case ends in `open` seeing `closed`.
      stopping ??= micStarting.then((on) =>
        on
          ? withTimeout(stopMicCapture(), STOP_MIC_TIMEOUT_MS, 'stopping the microphone')
          : undefined,
      );
      return strict ? stopping : stopping.catch(() => undefined);
    },
    clip() {
      if (chunks.length === 0) return { kind: 'no-audio' };
      const pcm = mergePcmChunks(chunks);
      const ms = Math.round((pcm.length / SAMPLE_RATE) * 1000);
      return ms < MIN_UTTERANCE_MS ? { kind: 'too-short', ms } : pcm;
    },
    outcome(text) {
      if (chunks.length === 0) return { kind: 'no-audio' };
      const heard = text.trim();
      return heard.length > 0 ? { kind: 'text', text: heard } : { kind: 'no-speech' };
    },
  };
}
