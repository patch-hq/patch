// The one place a request put to a peer over its link waits for the answer that carries the same `requestId`.
// The server binds it for hosts (`host-asks.ts`) and devices (`device-control.ts`), the host for the server
// (`server-asks.ts`). Nothing else keeps a pending map, a timer or a listener of its own for this.
//
// An ask settles exactly once: with the answer, and only from the peer that was asked; as `offline` the moment
// the frame does not go or the peer's link drops or is forgotten; or as `timeout`, the last resort. A caller
// that is no longer interested drops the ask with a signal.

/** What an ask needs of a link to a set of peers. */
export interface AskPeers<F extends { type: string }> {
  /** The peer a frame that names none is for, or null when no peer can be named. Pure: nothing is sent. */
  resolve(frame: F): string | null;
  /** Sends `frame` to `peerId`; false when it did not go. */
  send(surfaceId: string, frame: F, peerId: string): boolean;
  /** Every frame a peer sends, with who sent it. The handler says whether the frame answered an ask. */
  onFrame(handler: (frame: F, from: string | null) => boolean): void;
  /**
   * A peer's link dropped, or the peer was forgotten: nothing it was asked will be answered. `uncertain` says the
   * answer may still come on the next link; asks that opted into `survivesUncertainDrop` keep waiting then.
   */
  onGone(handler: (peerId: string, uncertain?: boolean) => void): void;
}

/** Calls `onExpire` after `ms` of waiting; returns what cancels it. */
export type Deadline = (ms: number, onExpire: () => void) => () => void;

export const plainDeadline: Deadline = (ms, onExpire) => {
  const timer = setTimeout(onExpire, ms);
  return () => clearTimeout(timer);
};

export type AskResult<A> =
  | { kind: 'answer'; answer: A; peerId: string }
  | { kind: 'offline'; peerId: string | null }
  | { kind: 'timeout'; peerId: string };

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
  peerId: string;
  expects: string;
  stream?: Streaming<F>;
  survivesUncertainDrop: boolean;
  /** Armed once the frame has gone. */
  cancelTimer?: () => void;
  /** Starts the timeout over; set once the frame has gone. */
  rearm?: () => void;
  settle: (result: AskResult<unknown>) => void;
  /** Ends the ask by rejecting it. */
  fail: (err: unknown) => void;
}

export function createAsks<
  F extends { type: string; requestId?: string },
  A extends Record<string, string>,
>(
  peers: AskPeers<F>,
  answers: A,
  deps: {
    idGenerator: () => string;
    logger: { warn: (obj: object, msg: string) => void };
    deadline: Deadline;
  },
) {
  const waiting = new Map<string, Waiting<F>>();
  const byPeer = new Map<string, Set<string>>();

  const drop = (requestId: string): Waiting<F> | undefined => {
    const w = waiting.get(requestId);
    if (!w) return undefined;
    w.cancelTimer?.();
    waiting.delete(requestId);
    const ids = byPeer.get(w.peerId);
    ids?.delete(requestId);
    if (ids?.size === 0) byPeer.delete(w.peerId);
    return w;
  };

  // Only a frame of the type `answers` pairs with the ask (or one it streams), from the peer asked, settles it.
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
      let final: boolean;
      try {
        final = w.stream?.onFrame(frame as never) === true;
      } catch (err) {
        drop(requestId);
        w.fail(err);
        return true;
      }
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

  peers.onGone((peerId, uncertain) => {
    for (const requestId of [...(byPeer.get(peerId) ?? [])]) {
      if (uncertain && waiting.get(requestId)?.survivesUncertainDrop) continue;
      drop(requestId)?.settle({ kind: 'offline', peerId });
    }
  });

  return {
    /**
     * Asks `peerId` (or whichever peer the link resolves the frame to) and says how it ended. `Q`'s type picks
     * the answer's. An ask that cannot name a peer ends offline with none. With `stream`, `timeoutMs` is how
     * long the peer may stay silent; null waits for the answer or the peer's loss. Aborting `signal` drops the
     * ask at once and rejects with the signal's reason, logging nothing. Throws when the id is already waiting:
     * two asks under one id would end each other.
     */
    ask<Q extends F & { type: keyof A & string }, S extends F['type'] = never>(a: {
      peerId?: string;
      surfaceId: string;
      timeoutMs: number | null;
      survivesUncertainDrop?: boolean;
      frame: (requestId: string) => Q;
      stream?: Streaming<F, S>;
      signal?: AbortSignal;
    }): Promise<AskResult<Extract<F, { type: A[Q['type']] }>>> {
      const requestId = deps.idGenerator();
      if (waiting.has(requestId)) throw new Error(`ask: ${requestId} is already waiting`);
      const frame = a.frame(requestId);
      const expects = answers[frame.type];
      if (expects === undefined) throw new Error(`no answer is paired with ${frame.type}`);
      return new Promise((resolve, reject) => {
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
        const fail = (err: unknown): void => {
          a.signal?.removeEventListener('abort', onAbort);
          reject(err);
        };
        if (a.signal?.aborted) {
          reject(a.signal.reason);
          return;
        }
        let peerId: string | null;
        try {
          peerId = a.peerId ?? peers.resolve(frame);
        } catch (err) {
          reject(err);
          return;
        }
        if (peerId === null) {
          finish({ kind: 'offline', peerId: null });
          return;
        }
        // Waiting under its peer before the frame goes, so an answer, or the peer's loss, inside `send` counts.
        const w: Waiting<F> = {
          peerId,
          expects,
          survivesUncertainDrop: a.survivesUncertainDrop === true,
          ...(a.stream ? { stream: a.stream as unknown as Streaming<F> } : {}),
          settle: finish,
          fail,
        };
        a.signal?.addEventListener('abort', onAbort, { once: true });
        waiting.set(requestId, w);
        index(peerId, requestId);
        let sent: boolean;
        try {
          sent = peers.send(a.surfaceId, frame, peerId);
        } catch (err) {
          if (waiting.get(requestId) === w) drop(requestId);
          fail(err);
          return;
        }
        if (waiting.get(requestId) !== w) return;
        if (!sent) {
          drop(requestId);
          finish({ kind: 'offline', peerId });
          return;
        }
        const { timeoutMs } = a;
        if (timeoutMs === null) return;
        w.rearm = () => {
          w.cancelTimer?.();
          w.cancelTimer = deps.deadline(timeoutMs, () => {
            drop(requestId);
            finish({ kind: 'timeout', peerId });
          });
        };
        w.rearm();
      });
    },

    /** Asks still waiting. */
    inFlight: (): number => waiting.size,
  };

  function index(peerId: string, requestId: string): void {
    const ids = byPeer.get(peerId) ?? new Set<string>();
    ids.add(requestId);
    byPeer.set(peerId, ids);
  }
}
