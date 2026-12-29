// The one place a request the server puts to a peer over its link waits for the answer that carries the same
// `requestId` (hosts bind it in `host-asks.ts`). A route never keeps a pending map, a timer or a listener of
// its own for this.
//
// An ask settles exactly once: with the answer, and only from the peer that was asked; as `offline` the moment
// the frame does not go or the peer's link drops or is forgotten; or as `timeout`, the last resort. A caller
// that is no longer interested drops the ask with a signal.

import type { Logger } from 'pino';
import type { Refused } from './caller/caller.js';

/** What an ask needs of a link to a set of peers. */
export interface AskPeers<F extends { type: string }> {
  /** Sends `frame` to `peerId`, or to the peer the link picks when none is named. Says where it went, or null. */
  route(surfaceId: string, frame: F, peerId?: string): string | null;
  /** Every frame a peer sends, with who sent it. The handler says whether the frame answered an ask. */
  onFrame(handler: (frame: F, from: string | null) => boolean): void;
  /** A peer's link dropped, or the peer was forgotten: nothing it was asked will be answered. */
  onGone(handler: (peerId: string) => void): void;
}

export type AskResult<A> =
  | { kind: 'answer'; answer: A; peerId: string }
  | { kind: 'offline'; peerId: string | null }
  | { kind: 'timeout'; peerId: string };

/** How a route words a refusal: its status per refusal code, and what to say when the host gave no message. */
export interface RefusalWords {
  what: string;
  statuses?: Readonly<Record<string, number>>;
  /** For a code `statuses` does not name. */
  otherStatus?: number;
  timeout?: { status?: number; message?: string };
}

/** An answer that can say no: `ok` false with the code and words of the refusal. */
export interface Refusing {
  ok: boolean;
  error?: { code?: string; message?: string } | string;
}

/**
 * Frames of these types, from the asked peer with the ask's `requestId`, go to `onFrame` until the answer arrives.
 * When the answer is a run of frames of one type ending in a final one, `onFrame` returns true for the final
 * frame: the ask settles with it as the answer.
 */
export interface Streaming<F extends { type: string }, S extends F['type'] = F['type']> {
  types: readonly S[];
  onFrame: (frame: Extract<F, { type: S }>) => boolean | void;
}

interface Waiting<F extends { type: string }> {
  /** Who was asked; null while an unaddressed ask is still being routed. */
  peerId: string | null;
  expects: string;
  stream?: Streaming<F>;
  /** Armed once the frame has gone. */
  timer?: NodeJS.Timeout;
  /** Starts the timeout over; set once the frame has gone. */
  rearm?: () => void;
  settle: (result: AskResult<unknown>) => void;
}

export function createAsks<
  F extends { type: string; requestId?: string },
  A extends Record<string, string>,
>(
  peers: AskPeers<F>,
  answers: A,
  deps: {
    idGenerator: () => string;
    logger: Pick<Logger, 'warn'>;
    away: (peerId: string | null) => object;
  },
) {
  const waiting = new Map<string, Waiting<F>>();
  const byPeer = new Map<string, Set<string>>();

  const drop = (requestId: string): Waiting<F> | undefined => {
    const w = waiting.get(requestId);
    if (!w) return undefined;
    clearTimeout(w.timer);
    waiting.delete(requestId);
    if (w.peerId !== null) {
      const ids = byPeer.get(w.peerId);
      ids?.delete(requestId);
      if (ids?.size === 0) byPeer.delete(w.peerId);
    }
    return w;
  };

  peers.onFrame((frame, from) => {
    const { requestId } = frame;
    if (requestId === undefined) return false;
    const w = waiting.get(requestId);
    const streamed = w?.stream?.types.includes(frame.type) === true;
    if (!w || (frame.type !== w.expects && !streamed)) return false;
    if (from === null || from !== w.peerId) {
      deps.logger.warn(
        { requestId, asked: w.peerId, from },
        'ask: frame from a peer that was not asked; ignoring',
      );
      return false;
    }
    if (streamed) {
      const final = w.stream?.onFrame(frame as never) === true;
      if (waiting.get(requestId) !== w) return true;
      if (!final) {
        w.rearm?.();
        return true;
      }
    }
    drop(requestId);
    w.settle({ kind: 'answer', answer: frame, peerId: from });
    return true;
  });

  peers.onGone((peerId) => {
    for (const requestId of [...(byPeer.get(peerId) ?? [])]) {
      drop(requestId)?.settle({ kind: 'offline', peerId });
    }
  });

  return {
    /**
     * Asks `peerId` (or whichever peer the link picks) and says how it ended. `Q`'s type picks the answer's.
     * With `stream`, `timeoutMs` is how long the peer may stay silent. Aborting `signal` drops the ask at once
     * and rejects with the signal's reason, logging nothing.
     */
    ask<Q extends F & { type: keyof A & string }, S extends F['type'] = never>(a: {
      peerId?: string;
      surfaceId: string;
      timeoutMs: number;
      frame: (requestId: string) => Q;
      stream?: Streaming<F, S>;
      signal?: AbortSignal;
    }): Promise<AskResult<Extract<F, { type: A[Q['type']] }>>> {
      const requestId = deps.idGenerator();
      const frame = a.frame(requestId);
      const expects = answers[frame.type];
      if (expects === undefined) throw new Error(`no answer is paired with ${frame.type}`);
      return new Promise((resolve, reject) => {
        // The listener only settles an answer of the type `answers` pairs with this request's.
        const onAbort = (): void => {
          drop(requestId);
          reject(a.signal?.reason);
        };
        const finish = (result: AskResult<unknown>): void => {
          a.signal?.removeEventListener('abort', onAbort);
          if (result.kind !== 'answer') {
            deps.logger.warn(
              { type: frame.type, requestId, peerId: result.peerId },
              `ask: ${result.kind}`,
            );
          }
          resolve(result as AskResult<Extract<F, { type: A[Q['type']] }>>);
        };
        // Waiting before the frame goes, so an answer given inside `route` is still matched.
        const w: Waiting<F> = {
          peerId: a.peerId ?? null,
          expects,
          ...(a.stream ? { stream: a.stream as unknown as Streaming<F> } : {}),
          settle: finish,
        };
        if (a.signal?.aborted) {
          reject(a.signal.reason);
          return;
        }
        a.signal?.addEventListener('abort', onAbort, { once: true });
        waiting.set(requestId, w);
        if (w.peerId !== null) index(w.peerId, requestId);
        let went: string | null;
        try {
          went = peers.route(a.surfaceId, frame, a.peerId);
        } catch (err) {
          drop(requestId);
          a.signal?.removeEventListener('abort', onAbort);
          reject(err);
          return;
        }
        if (went === null) {
          drop(requestId);
          finish({ kind: 'offline', peerId: w.peerId });
          return;
        }
        if (waiting.get(requestId) !== w) return;
        w.peerId = went;
        index(went, requestId);
        const peerId = went;
        w.rearm = () => {
          clearTimeout(w.timer);
          w.timer = setTimeout(() => {
            drop(requestId);
            finish({ kind: 'timeout', peerId });
          }, a.timeoutMs);
        };
        w.rearm();
      });
    },

    unwrap,

    /** Asks still waiting. */
    inFlight: (): number => waiting.size,
  };

  /**
   * The answer, or the refusal a route sends in its place: 503 for offline, 504 for a timeout and, when `words`
   * is given, the status of the code the host refused with.
   */
  function unwrap<R>(result: AskResult<R>): { answer: R } | Refused;
  function unwrap<R extends Refusing>(
    result: AskResult<R>,
    words: RefusalWords,
  ): { answer: R } | Refused;
  function unwrap(
    result: AskResult<Partial<Refusing>>,
    words?: RefusalWords,
  ): { answer: unknown } | Refused {
    if (result.kind === 'offline') return { status: 503, refusal: deps.away(result.peerId) };
    if (result.kind === 'timeout') {
      const { status = 504, message } = words?.timeout ?? {};
      return { status, refusal: { error: 'daemon_timeout', ...(message ? { message } : {}) } };
    }
    const { answer } = result;
    if (words === undefined || answer.ok) return { answer };
    const {
      code = 'internal',
      message,
      ...rest
    } = typeof answer.error === 'object' ? answer.error : {};
    return {
      status: words.statuses?.[code] ?? words.otherStatus ?? 502,
      refusal: { error: code, message: message ?? words.what, ...rest },
    };
  }

  function index(peerId: string, requestId: string): void {
    const ids = byPeer.get(peerId) ?? new Set<string>();
    ids.add(requestId);
    byPeer.set(peerId, ids);
  }
}
