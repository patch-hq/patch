// The one place this host asks the server something and waits for the answer that carries the same `requestId`
// (the core is `createAsks` in @patch/wire, the pairs are `SERVER_ANSWER_TO`). Nothing else on the host keeps a
// map of waiting asks, a timer or a listener for this.
//
// An ask says what becomes of it in the two cases where the link matters, so no caller works that out from the
// function it happened to send with:
//   `down`  the link is down when it is made: `fail` at once, nothing sent (the default), or `hold` the frame
//           in the link's buffer for the reconnect, still bounded by its timeout.
//   `drop`  the link drops after it was sent: `wait` for its timeout, since the answer may arrive on the next
//           link (the default), or `fail` at once. A drop the server announced (a restart) always fails it: that
//           answer is lost whatever the ask says.
// An ask is never sent twice; a caller that is safe to repeat repeats it.

import { randomUUID } from 'node:crypto';
import {
  createAsks,
  SERVER_ANSWER_TO,
  type ServerAnswerTo,
  type ServerRequest,
  type WireEvent,
} from '@patch/wire';
import type { Logger } from 'pino';
import { deadline } from './deadline.js';
import { rows, type FrameTable } from './link/router.js';
import type { LinkDrop } from './linkDropCause.js';
import type { LinkPort } from './linkPort.js';
import { createLegacyAnswers } from './server-asks-legacy.js';

const SERVER = 'server';

/** What a caller says when an ask does not end in an answer. */
export interface ServerAskFailures {
  /** Nothing was sent: the link is down. */
  offline: () => Error;
  /** It was sent and the link dropped without the answer coming. */
  lost: () => Error;
  timeout: (timeoutMs: number) => Error;
}

export interface ServerAskOptions<Q extends ServerRequest> {
  frame: (requestId: string) => Q;
  /** Null waits for the answer or a drop. */
  timeoutMs: number | null;
  failures: ServerAskFailures;
  down?: 'fail' | 'hold';
  drop?: 'fail' | 'wait';
  /** Aborting it drops the ask at once and rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * A server below protocol 28 may answer a list without the id: the chat it was asked about names the ask, and
   * `answeredWithoutId` is called when the answer turns out to have come that way.
   */
  legacy?: { sourceChatId: string; answeredWithoutId: () => void };
}

type Frame = WireEvent & { requestId?: string };

export function createServerAsks(deps: {
  link: Pick<LinkPort, 'send' | 'isLinkOnline'>;
  logger: Pick<Logger, 'warn'>;
  idGenerator?: () => string;
}) {
  let onFrame: (frame: Frame, from: string | null) => boolean = () => false;
  let onGone: (peerId: string, uncertain?: boolean) => void = () => undefined;
  const asks = createAsks<Frame, typeof SERVER_ANSWER_TO>(
    {
      resolve: () => SERVER,
      send: (_surfaceId, frame) => (deps.link.send(frame), true),
      onFrame: (handler) => void (onFrame = handler),
      onGone: (handler) => void (onGone = handler),
    },
    SERVER_ANSWER_TO,
    { idGenerator: deps.idGenerator ?? randomUUID, logger: deps.logger, deadline },
  );
  const legacy = createLegacyAnswers();

  const hear = (event: WireEvent): void => void onFrame(legacy.stamp(event), SERVER);

  return {
    /** The link frames that answer asks. */
    frames: rows(Object.values(SERVER_ANSWER_TO), hear) satisfies FrameTable,
    /** An answer the server sent, for a row that wants to see it before the asks do. */
    hear,

    isOnline: (): boolean => deps.link.isLinkOnline(),

    /** The link dropped: asks that cannot outlive it end now, and every ask when the server said it is restarting. */
    gone: (drop: LinkDrop): void => onGone(SERVER, drop.cause !== 'server-restart'),

    /** The answer; throws what `failures` says when the link was down, dropped or the server did not answer in time. */
    async ask<Q extends ServerRequest>(a: ServerAskOptions<Q>): Promise<ServerAnswerTo<Q>> {
      if (a.down !== 'hold' && !deps.link.isLinkOnline()) throw a.failures.offline();
      let untrack: (() => void) | undefined;
      try {
        const result = await asks.ask({
          surfaceId: SERVER,
          peerId: SERVER,
          timeoutMs: a.timeoutMs,
          ...(a.signal ? { signal: a.signal } : {}),
          survivesUncertainDrop: a.drop !== 'fail',
          frame: (requestId) => {
            const frame = a.frame(requestId);
            if (a.legacy) {
              untrack = legacy.track(
                requestId,
                SERVER_ANSWER_TO[frame.type],
                a.legacy.sourceChatId,
                a.legacy.answeredWithoutId,
              );
            }
            return frame;
          },
        });
        if (result.kind === 'offline') throw a.failures.lost();
        if (result.kind === 'timeout') throw a.failures.timeout(a.timeoutMs ?? 0);
        return result.answer as ServerAnswerTo<Q>;
      } finally {
        untrack?.();
      }
    },
  };
}

export type ServerAsks = ReturnType<typeof createServerAsks>;
