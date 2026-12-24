// The live leg of a streaming dictation, carried on after a drop (spec/07 § Dictation engines). The host says
// which words are settled (`audio.dictation_confirmed`: a number of samples and every word before them); when the
// socket is lost a new session is opened and given the audio from there on, and its words join the settled ones.
// Nothing before the mark is heard, or paid for, twice. A leg that cannot carry on — the host never settled
// anything it can vouch for, the unsettled audio is too long to send again, the link keeps failing — says so, and
// the stop reads the recording from the mark instead of from its start.
//
// No timers: a session is opened again when the socket is lost and the link is up, and when the link comes back.

const SAMPLE_RATE = 16000;

/** The most audio sent again after a drop; past it the stop reads the rest instead. */
export const MAX_REPLAY_SAMPLES = 3 * 60 * SAMPLE_RATE;
/** Sessions opened again for one dictation. */
export const MAX_RESUMES = 5;
/** How long a stop waits for the host's last words. */
export const LEG_FINISH_TIMEOUT_MS = 45_000;

export function joinWords(...parts: string[]): string {
  return parts.filter((p) => p.length > 0).join(' ');
}

/** The audio from sample `from` to the end of what was captured. */
export function samplesFrom(chunks: readonly Int16Array[], from: number): Int16Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Int16Array(Math.max(0, total - from));
  let pos = 0;
  let written = 0;
  for (const c of chunks) {
    const end = pos + c.length;
    if (end > from) {
      const part = c.subarray(Math.max(0, from - pos));
      out.set(part, written);
      written += part.length;
    }
    pos = end;
  }
  return out;
}

export interface LegSocket {
  send(pcm: Int16Array): void;
  finish(): void;
  close(): void;
}

export interface LegFrames {
  onPartial(text: string): void;
  onFinal(text: string): void;
  onConfirmed(samples: number, text: string): void;
  /** The socket is gone (`resumable`), or the host answered with a failure that a new session would only repeat. */
  onLost(failure: unknown, resumable: boolean): void;
}

export interface LiveLegOptions {
  /** Open a new session; what is sent before it is up is queued by the socket. */
  open(frames: LegFrames): LegSocket;
  /** Every sample captured from `from` on. */
  audioFrom(from: number): Int16Array;
  /** Samples captured so far. */
  captured(): number;
  link: { isUp(): boolean; onUp(cb: () => void): () => void };
  /** The words so far: the settled ones, and what this session has heard after them. */
  onWords(text: string): void;
  /** The live words have stopped for good (the notice is the surface's own, from the failure). */
  onStopped(failure: unknown): void;
  /** The live words are back after a drop. */
  onBack(): void;
}

export type LegResult =
  | { kind: 'text'; text: string }
  /** The live words cannot vouch for the rest: read the recording from `from`, and put `prefix` before it. */
  | { kind: 'tail'; from: number; prefix: string };

export interface LiveLeg {
  push(pcm: Int16Array): void;
  finish(timeoutMs?: number): Promise<LegResult>;
  close(): void;
}

export function createLiveLeg(o: LiveLegOptions): LiveLeg {
  let settledSamples = 0;
  let settledText = '';
  let base = 0;
  let prior = '';
  let socket: LegSocket | null = null;
  let state: 'live' | 'waiting' | 'stopped' = 'live';
  let resumes = 0;
  let closed = false;
  let unlink: (() => void) | null = null;
  let pendingFinal: { resolve(r: LegResult): void } | null = null;
  let gone = false;

  const tail = (): LegResult => ({ kind: 'tail', from: settledSamples, prefix: settledText });

  let opened = 0;

  function open(): void {
    base = settledSamples;
    prior = settledText;
    gone = false;
    const id = ++opened;
    const live = (): boolean => !closed && id === opened;
    socket = o.open({
      onPartial: (text) => {
        if (!live()) return;
        back();
        o.onWords(joinWords(prior, text));
      },
      onFinal: (text) => {
        if (live()) pendingFinal?.resolve({ kind: 'text', text: joinWords(prior, text) });
      },
      onConfirmed: (samples, text) => {
        if (!live()) return;
        back();
        if (base + samples <= settledSamples) return;
        settledSamples = base + samples;
        settledText = joinWords(prior, text);
      },
      onLost: (failure, resumable) => {
        if (!live() || gone) return;
        gone = true;
        socket?.close();
        if (resumable) lose(failure);
        else stop(failure);
      },
    });
  }

  let announced = false;
  function back(): void {
    if (announced) {
      announced = false;
      o.onBack();
    }
  }

  function stop(failure: unknown): void {
    state = 'stopped';
    unlink?.();
    unlink = null;
    socket = null;
    pendingFinal?.resolve(tail());
    o.onStopped(failure);
  }

  function lose(failure: unknown): void {
    socket = null;
    if (pendingFinal) {
      pendingFinal.resolve(tail());
      return;
    }
    if (o.captured() - settledSamples > MAX_REPLAY_SAMPLES || resumes >= MAX_RESUMES) {
      stop(failure);
      return;
    }
    state = 'waiting';
    unlink ??= o.link.onUp(() => resume());
    if (o.link.isUp()) resume();
    else {
      announced = true;
      o.onStopped(failure);
    }
  }

  function resume(): void {
    if (state !== 'waiting') return;
    if (o.captured() - settledSamples > MAX_REPLAY_SAMPLES) {
      stop('the unsettled audio is too long to send again');
      return;
    }
    resumes++;
    state = 'live';
    open();
    const replay = o.audioFrom(settledSamples);
    if (replay.length > 0) socket!.send(replay);
  }

  open();

  return {
    push(pcm) {
      if (state === 'live' && socket) socket.send(pcm);
    },
    finish(timeoutMs = LEG_FINISH_TIMEOUT_MS) {
      if (state !== 'live' || !socket) {
        // Stopped while waiting for the link: nothing is opened again for a dictation that is over.
        state = 'stopped';
        unlink?.();
        unlink = null;
        return Promise.resolve(tail());
      }
      return new Promise<LegResult>((resolve) => {
        const timer = setTimeout(() => done(tail()), timeoutMs);
        const done = (r: LegResult): void => {
          clearTimeout(timer);
          pendingFinal = null;
          resolve(r);
        };
        pendingFinal = { resolve: done };
        socket!.finish();
      });
    },
    close() {
      closed = true;
      unlink?.();
      unlink = null;
      socket?.close();
      socket = null;
    },
  };
}
