import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { HostLink } from '../host-link.js';

/** Why a host gave no answer: it is not linked (or left before answering), or it stayed silent. */
export type NoAnswer = 'offline' | 'timeout';

type Answer<T extends WireEvent['type']> = Extract<WireEvent, { type: T }>;

/**
 * Ask a host one thing over its link and wait for the answer that carries the same `requestId`. `null` as the
 * host is no host at all. A request that was not sent, or whose host leaves, is answered `offline` at once.
 */
export function hostAsker<T extends WireEvent['type']>(
  deps: {
    hostLink: Pick<HostLink, 'onEvent' | 'onHostStatus' | 'send' | 'sendTo'>;
    idGenerator: () => string;
    logger: Pick<Logger, 'warn'>;
  },
  types: readonly T[],
  timeoutMs: number,
): (
  hostId: string | null,
  surfaceId: string,
  build: (requestId: string) => WireEvent,
  named?: boolean,
) => Promise<Answer<T> | NoAnswer> {
  const waiting = new Map<
    string,
    { hostId: string | null; settle: (r: Answer<T> | NoAnswer) => void }
  >();
  deps.hostLink.onEvent((event) => {
    if (!(types as readonly string[]).includes(event.type)) return;
    const answer = event as Answer<T> & { requestId: string };
    waiting.get(answer.requestId)?.settle(answer);
  });
  deps.hostLink.onHostStatus((hostId, status) => {
    if (status === 'online') return;
    for (const w of waiting.values()) if (w.hostId === hostId) w.settle('offline');
  });
  return (hostId, surfaceId, build, named = false) => {
    const requestId = deps.idGenerator();
    return new Promise((resolve) => {
      const settle = (r: Answer<T> | NoAnswer): void => {
        clearTimeout(timer);
        waiting.delete(requestId);
        if (typeof r === 'string') deps.logger.warn({ hostId, requestId }, `voice: host ${r}`);
        resolve(r);
      };
      const timer = setTimeout(() => settle('timeout'), timeoutMs);
      waiting.set(requestId, { hostId, settle });
      if (hostId === null) return settle('offline');
      const went = named
        ? deps.hostLink.sendTo(hostId, surfaceId, build(requestId))
        : deps.hostLink.send(surfaceId, build(requestId));
      if (!went) settle('offline');
    });
  };
}

/**
 * Ask whichever linked host will answer, for work with no home (a clip to read has none): the account's default host
 * first, then each other linked host once, each only when the one before it left or was not reachable. `offline`
 * then means no host is linked at all. A host that answered late, after it was given up on, is ignored: its
 * request is no longer waited for, so one clip is never answered twice.
 */
export async function askAnyHost<A>(
  ask: (
    hostId: string | null,
    surfaceId: string,
    build: (requestId: string) => WireEvent,
    named?: boolean,
  ) => Promise<A | NoAnswer>,
  hostLink: Pick<HostLink, 'hostId' | 'onlineHostIds'>,
  surfaceId: string,
  build: (requestId: string) => WireEvent,
): Promise<A | NoAnswer> {
  const first = hostLink.hostId();
  const tried = new Set<string>();
  for (;;) {
    const online = hostLink.onlineHostIds();
    const next = (first !== null && online.includes(first) ? [first] : [])
      .concat(online)
      .find((h) => !tried.has(h));
    if (next === undefined) return 'offline';
    tried.add(next);
    // The default host is the one `send` reaches; any other is named.
    const answer = await ask(next, surfaceId, build, next !== first);
    if (answer !== 'offline') return answer;
  }
}
