// Silero VAD for a direct call (spec/07 § Direct calls → who is speaking). The
// model is run by the surface (onnxruntime-web on web and desktop, onnxruntime on
// Android); what is shared is the model's pin and the window/state handling, so
// every surface feeds it the same way the host does (`packages/host/src/audio/vad.ts`).

/**
 * The model every surface runs for a direct call, served with the SPA by the
 * Patch server (the release fetches it, pinned, with `scripts/fetch-vendor.mjs`).
 * A surface checks the bytes against this before loading them.
 */
export const SILERO_VAD_MODEL = {
  path: '/app/models/silero_vad.onnx',
  sha256: '1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3',
} as const;

export const SILERO_VAD_LABEL = 'Silero VAD';
export const SILERO_SAMPLE_RATE = 16000;
/** The model takes exactly this many 16 kHz samples per step. */
export const SILERO_WINDOW = 512;
/** Each step is prefixed with the last this-many samples of the previous one; without them the model sees no onsets. */
export const SILERO_CONTEXT = 64;
/** The model's recurrent state is [2, 1, 128]. */
export const SILERO_STATE_SIZE = 2 * 128;
export const SILERO_WINDOW_MS = (SILERO_WINDOW / SILERO_SAMPLE_RATE) * 1000;

/** Pipecat's VAD defaults: `confidence` and `start_secs`. */
export const DEFAULT_VAD_THRESHOLD = 0.7;
export const DEFAULT_MIN_SPEECH_MS = 200;
export const DEFAULT_INTERRUPT_MIN_SPEECH_MS = 200;
/** Pipecat Smart Turn's `stop_secs`: this much quiet ends the turn whatever Smart Turn says. */
export const DEFAULT_TURN_END_QUIET_MS = 3000;
/** Pipecat's `stop_secs` with Smart Turn: this much quiet after speech asks Smart Turn whether the speaker has finished. */
export const DEFAULT_PAUSE_MS = 200;
/** Silero's reference hysteresis: speech under way stops only this far below the threshold. */
export const DEFAULT_END_BAND = 0.15;

/** One model step: `input` is [context ++ window] (576 floats), `state` the recurrent state (256 floats). */
export type SileroRun = (
  input: Float32Array,
  state: Float32Array,
) => Promise<{ probability: number; state: Float32Array }>;

export interface SileroStepper {
  /** The speech probability of the next 512-sample window of the stream. */
  probability(window: Int16Array): Promise<number>;
  /** Forget the stream so far (a new call, or after the mic was off). */
  reset(): void;
}

/** Carries Silero's context and recurrent state between windows around a surface's model run. */
export function createSileroStepper(run: SileroRun): SileroStepper {
  let context = new Float32Array(SILERO_CONTEXT);
  let state = new Float32Array(SILERO_STATE_SIZE);
  return {
    async probability(window) {
      if (window.length !== SILERO_WINDOW)
        throw new Error(
          `Silero VAD takes ${SILERO_WINDOW} samples at a time, not ${window.length}`,
        );
      const input = new Float32Array(SILERO_CONTEXT + SILERO_WINDOW);
      input.set(context, 0);
      for (let i = 0; i < SILERO_WINDOW; i++) input[SILERO_CONTEXT + i] = (window[i] ?? 0) / 32768;
      const out = await run(input, state);
      if (!Number.isFinite(out.probability)) throw new Error('the model returned no probability');
      state = out.state;
      context = input.slice(SILERO_WINDOW);
      return out.probability;
    },
    reset() {
      context = new Float32Array(SILERO_CONTEXT);
      state = new Float32Array(SILERO_STATE_SIZE);
    },
  };
}

/**
 * Many independent streams (a call, dictation, each lane of a meeting) on one
 * model. Each stream has its own context and recurrent state, so one stream's
 * windows never disturb another's; the model itself runs one window at a time.
 */
export interface SileroStreams {
  probability(stream: number, window: Int16Array): Promise<number>;
  reset(stream: number): void;
  close(stream: number): void;
}

export function createSileroStreams(run: SileroRun): SileroStreams {
  const steppers = new Map<number, SileroStepper>();
  let tail: Promise<unknown> = Promise.resolve();
  // One model run at a time: the runtime does not take two on one session.
  const serial: SileroRun = (input, state) => {
    const r = tail.then(() => run(input, state));
    tail = r.catch(() => undefined);
    return r;
  };
  const of = (stream: number): SileroStepper => {
    let s = steppers.get(stream);
    if (!s) {
      s = createSileroStepper(serial);
      steppers.set(stream, s);
    }
    return s;
  };
  return {
    probability: (stream, window) => of(stream).probability(window),
    reset: (stream) => of(stream).reset(),
    close: (stream) => void steppers.delete(stream),
  };
}

/** What Settings → Voice calls → Direct calls offers. */
export const MIN_SPEECH_MS_CHOICES = ['100', '200', '400', '600'] as const;
export const INTERRUPT_MIN_SPEECH_MS_CHOICES = ['200', '400', '600', '1000'] as const;
export const TURN_END_QUIET_MS_CHOICES = ['1000', '2000', '3000', '5000', '8000'] as const;
export const PAUSE_MS_CHOICES = ['200', '300', '500', '700', '1000', '1500'] as const;

/** The direct-call speech settings, an absent one at Pipecat's default. */
export function directCallVadSettings(prefs: {
  directCallVadThreshold?: number | undefined;
  directCallMinSpeechMs?: number | undefined;
  directCallInterruptMinSpeechMs?: number | undefined;
  directCallTurnEndQuietMs?: number | undefined;
  directCallPauseMs?: number | undefined;
  directCallEndBand?: number | undefined;
}): {
  threshold: number;
  minSpeechMs: number;
  interruptMinSpeechMs: number;
  turnEndQuietMs: number;
  pauseMs: number;
  endBand: number;
} {
  return {
    threshold: prefs.directCallVadThreshold ?? DEFAULT_VAD_THRESHOLD,
    minSpeechMs: prefs.directCallMinSpeechMs ?? DEFAULT_MIN_SPEECH_MS,
    interruptMinSpeechMs: prefs.directCallInterruptMinSpeechMs ?? DEFAULT_INTERRUPT_MIN_SPEECH_MS,
    turnEndQuietMs: prefs.directCallTurnEndQuietMs ?? DEFAULT_TURN_END_QUIET_MS,
    pauseMs: prefs.directCallPauseMs ?? DEFAULT_PAUSE_MS,
    endBand: prefs.directCallEndBand ?? DEFAULT_END_BAND,
  };
}

/** OpenAI Whisper's own `no_speech_threshold`: a segment whose `no_speech_prob` is above it is not speech. */
export const DEFAULT_NO_SPEECH_THRESHOLD = 0.6;

/** What Settings → Voice calls → Direct calls offers; the CLI may set any value in the preference's range. */
export const NO_SPEECH_CHOICES = ['0.3', '0.4', '0.5', '0.6', '0.7', '0.8'] as const;

/** OpenAI Whisper's own `logprob_threshold`: a segment whose `avg_logprob` is below it is not believed. */
export const DEFAULT_LOGPROB_THRESHOLD = -1;

/** What Settings offers for word confidence; the CLI may set any value in the preference's range. */
export const LOGPROB_CHOICES = ['-1.5', '-1.2', '-1', '-0.8', '-0.6'] as const;

const SPEECH_TUNING_KEYS = [
  'directCallVadThreshold',
  'directCallMinSpeechMs',
  'directCallInterruptMinSpeechMs',
  'directCallTurnEndQuietMs',
  'directCallPauseMs',
  'directCallEndBand',
  'directCallTurnComplete',
  'sttNoSpeechThreshold',
  'sttLogprobThreshold',
] as const;

/** Whether any speech-detection threshold or timing has been set away from its default. */
export function speechTuningIsCustom(
  prefs: Partial<Record<(typeof SPEECH_TUNING_KEYS)[number], number | undefined>>,
): boolean {
  return SPEECH_TUNING_KEYS.some((k) => prefs[k] !== undefined);
}

/** The speech-to-text "no speech" threshold, an absent one at Whisper's default. */
export function sttNoSpeechThreshold(prefs: { sttNoSpeechThreshold?: number | undefined }): number {
  return prefs.sttNoSpeechThreshold ?? DEFAULT_NO_SPEECH_THRESHOLD;
}

/** The speech-to-text word-confidence threshold, an absent one at Whisper's default. */
export function sttLogprobThreshold(prefs: { sttLogprobThreshold?: number | undefined }): number {
  return prefs.sttLogprobThreshold ?? DEFAULT_LOGPROB_THRESHOLD;
}
