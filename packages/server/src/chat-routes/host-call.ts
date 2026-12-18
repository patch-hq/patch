// A request the server puts to a host and answers a surface with once the host's response frame comes back.
// One listener matches every response to the call that is waiting for it by request id.

import type { FastifyReply } from 'fastify';
import type { WireEvent } from '@patch/wire';
import type { HostLink } from '../host-link.js';

type Response<T extends WireEvent['type']> = Extract<WireEvent, { type: T }>;

interface Waiting {
  type: string;
  resolve: (event: never) => void;
  timer: NodeJS.Timeout;
}

export interface HostCalls {
  /** Sends the frame `frame(requestId)` and resolves with the host's `responseType`, or 'timeout'. */
  call<T extends WireEvent['type']>(
    surfaceId: string,
    responseType: T,
    timeoutMs: number,
    frame: (requestId: string) => WireEvent,
  ): Promise<Response<T> | 'timeout'>;
}

export function hostCalls(hostLink: HostLink, idGenerator: () => string): HostCalls {
  const waiting = new Map<string, Waiting>();
  hostLink.onEvent((event) => {
    const requestId = (event as { requestId?: unknown }).requestId;
    if (typeof requestId !== 'string') return;
    const w = waiting.get(requestId);
    if (!w || w.type !== event.type) return;
    waiting.delete(requestId);
    clearTimeout(w.timer);
    w.resolve(event as never);
  });
  return {
    call(surfaceId, responseType, timeoutMs, frame) {
      const requestId = idGenerator();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(requestId);
          resolve('timeout');
        }, timeoutMs);
        waiting.set(requestId, { type: responseType, resolve: resolve as never, timer });
        hostLink.send(surfaceId, frame(requestId));
      });
    },
  };
}

interface HostAnswer {
  ok: boolean;
  error?: { code?: string; message?: string };
}

/** Answers the surface from a host's response: 504 on a timeout, the code's status on a refusal, else `ok`. */
export function respond<R extends HostAnswer>(
  reply: FastifyReply,
  result: R | 'timeout',
  statuses: Readonly<Record<string, number>>,
  what: string,
  ok: (r: R) => FastifyReply,
): FastifyReply {
  if (result === 'timeout') return reply.code(504).send({ error: 'daemon_timeout' });
  if (!result.ok) {
    const code = result.error?.code ?? 'internal';
    return reply
      .code(statuses[code] ?? 502)
      .send({ error: code, message: result.error?.message ?? what });
  }
  return ok(result);
}
