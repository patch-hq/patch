// The only way for the server to ask a host something and wait for its answer: a route calls `ask`, then
// `unwrap` for the refusal to send, and keeps no map, timer or listener of its own. A new question needs its
// pair in `ANSWER_TO` (@patch/wire). `HostLink.attach` announces a host offline before it takes a new socket,
// so asks sent on the old one settle as offline rather than timing out.

import type { Logger } from 'pino';
import { ANSWER_TO, createAsks, plainDeadline, type AskPeers, type AskResult } from '@patch/wire';
import type { Refused } from './caller/caller.js';
import type { RefuseAway } from './host-away-refusal.js';
import type { HostLink } from './host-link.js';

type Link = Pick<HostLink, 'sendTo' | 'hostFor' | 'onEvent' | 'onHostStatus' | 'onHostForgotten'>;

type Frame = Parameters<HostLink['send']>[1];

export function hostPeers(link: Link): AskPeers<Frame> {
  return {
    resolve: (frame) => link.hostFor(frame).hostId,
    send: (surfaceId, frame, hostId) => link.sendTo(hostId, surfaceId, frame),
    onFrame: (handler) =>
      void link.onEvent((frame, from) => {
        handler(frame, from);
      }),
    onGone: (handler) => {
      link.onHostStatus((hostId, status) => status === 'offline' && handler(hostId));
      link.onHostForgotten(handler);
    },
  };
}

/** How a route words a refusal: its status per refusal code, and what to say when the host gave no message. */
export interface RefusalWords {
  what: string;
  statuses?: Readonly<Record<string, number>>;
  /** For a code `statuses` does not name. */
  otherStatus?: number;
  timeout?: { status?: number; message?: string };
  /** Fields of the host's error that the refusal carries besides `error` and `message`; no other is passed on. */
  keep?: readonly string[];
}

/** An answer that can say no: `ok` false with the code and words of the refusal. */
export interface Refusing {
  ok: boolean;
  error?: { code?: string; message?: string } | string;
}

type Asks = ReturnType<typeof createAsks<Frame & { requestId?: string }, typeof ANSWER_TO>>;

/**
 * The answer, or the refusal a route sends in its place: 503 for offline, 504 for a timeout and, when `words`
 * is given, the status of the code the host refused with.
 */
interface Unwrap {
  <R>(result: AskResult<R>): { answer: R } | Refused;
  <R extends Refusing>(result: AskResult<R>, words: RefusalWords): { answer: R } | Refused;
}

export type HostAsks = Asks & { unwrap: Unwrap };

export function createHostAsks(deps: {
  hostLink: Link;
  idGenerator: () => string;
  logger: Pick<Logger, 'warn'>;
  refuseAway: RefuseAway;
}): HostAsks {
  const asks = createAsks<Frame & { requestId?: string }, typeof ANSWER_TO>(
    hostPeers(deps.hostLink),
    ANSWER_TO,
    { ...deps, deadline: plainDeadline },
  );

  function unwrap<R>(result: AskResult<R>): { answer: R } | Refused;
  function unwrap<R extends Refusing>(
    result: AskResult<R>,
    words: RefusalWords,
  ): { answer: R } | Refused;
  function unwrap(
    result: AskResult<Partial<Refusing>>,
    words?: RefusalWords,
  ): { answer: unknown } | Refused {
    if (result.kind === 'offline') {
      const { peerId } = result;
      return {
        status: 503,
        refusal:
          peerId === null
            ? { error: 'host_offline', message: 'The host is offline' }
            : deps.refuseAway(peerId),
      };
    }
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
    const kept = (words.keep ?? []).filter((name) => name in rest);
    return {
      status: words.statuses?.[code] ?? words.otherStatus ?? 502,
      refusal: {
        ...Object.fromEntries(kept.map((name) => [name, (rest as Record<string, unknown>)[name]])),
        error: code,
        message: message ?? words.what,
      },
    };
  }

  return { ...asks, unwrap };
}
