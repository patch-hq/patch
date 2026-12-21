// Deepgram Flux as a direct call's speech engine (spec/07 § Direct calls): the call's
// microphone is streamed to Flux through the chat's host, and Flux's own end-of-turn
// event ends the user's turn and supplies its words. These are its documented
// end-of-turn parameters, each at Deepgram's own default, and the events the host
// relays back (the device never holds the key or talks to Deepgram itself).

/** Confidence needed to trigger `EndOfTurn` (Deepgram: 0.5–1.0, default 0.7). */
export const DEFAULT_FLUX_EOT_THRESHOLD = 0.7;
export const FLUX_EOT_THRESHOLD_MIN = 0.5;
export const FLUX_EOT_THRESHOLD_MAX = 1;
/** Setting it turns on `EagerEndOfTurn` and `TurnResumed` (Deepgram: 0.3–0.9, off unless set). */
export const FLUX_EAGER_EOT_THRESHOLD_MIN = 0.3;
export const FLUX_EAGER_EOT_THRESHOLD_MAX = 0.9;
/** Silence after which Flux ends the turn whatever it thinks (Deepgram: 500–60000 ms, default 5000). */
export const DEFAULT_FLUX_EOT_TIMEOUT_MS = 5000;
export const FLUX_EOT_TIMEOUT_MS_MIN = 500;
export const FLUX_EOT_TIMEOUT_MS_MAX = 60000;

/** What a Flux stream is opened with. `eagerEotThreshold` absent is off. */
export interface FluxParams {
  model: string;
  eotThreshold: number;
  eagerEotThreshold?: number;
  eotTimeoutMs: number;
}

/** The account's Flux settings, an absent one at Deepgram's default. */
export function directCallFluxSettings(prefs: {
  directCallFluxEotThreshold?: number | undefined;
  directCallFluxEagerEotThreshold?: number | null | undefined;
  directCallFluxEotTimeoutMs?: number | undefined;
}): Omit<FluxParams, 'model'> {
  return {
    eotThreshold: prefs.directCallFluxEotThreshold ?? DEFAULT_FLUX_EOT_THRESHOLD,
    ...(typeof prefs.directCallFluxEagerEotThreshold === 'number'
      ? { eagerEotThreshold: prefs.directCallFluxEagerEotThreshold }
      : {}),
    eotTimeoutMs: prefs.directCallFluxEotTimeoutMs ?? DEFAULT_FLUX_EOT_TIMEOUT_MS,
  };
}

/** One thing Flux said about the stream, as the host relays it to the device. */
export type FluxEvent =
  | { kind: 'ready' }
  /** Nothing heard lately; the host says it is still there. */
  | { kind: 'ping' }
  | {
      kind: 'start' | 'update' | 'eager' | 'resumed' | 'end';
      turnIndex: number;
      transcript: string;
      /** Seconds of the stream the event covers up to. */
      windowEnd: number;
      /** When the first and the last word of the turn so far began and ended, seconds into the stream; absent when no words yet. */
      firstWordStart?: number;
      lastWordEnd?: number;
      confidence?: number;
      /** `end` only: Flux's own reason (`model`, `manual`, `timeout`). */
      trigger?: string;
      /** What the stream has cost so far, US dollars (`end` and `closed` only). */
      costUsd?: number | null;
    };
