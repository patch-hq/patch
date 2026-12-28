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
    hostLink: Pick<HostLink, 'onEvent' | 'onHostStatus' | 'send'>;
    idGenerator: () => string;
    logger: Pick<Logger, 'warn'>;
  },
  types: readonly T[],
  timeoutMs: number,
): (
  hostId: string | null,
  surfaceId: string,
  build: (requestId: string) => WireEvent,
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
  return (hostId, surfaceId, build) => {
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
      if (hostId === null || !deps.hostLink.send(surfaceId, build(requestId))) settle('offline');
    });
  };
}
