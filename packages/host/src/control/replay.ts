// The one caller that is not on the socket: the host running a request a person allowed after its call had
// gone (`permission/late.ts`). Its bearer is made in memory for that one run and is taken by it once. It is
// also honoured only on a request made in this process, so nothing that reaches the socket can use it.

import { randomBytes } from 'node:crypto';
import { Socket } from 'node:net';
import type { FastifyRequest } from 'fastify';
import type { ControlCaller } from './caller.js';

const PREFIX = 'replay.';

export const isReplayBearer = (bearer: string): boolean => bearer.startsWith(PREFIX);

export class Replays {
  private readonly pending = new Map<string, ControlCaller>();

  /** A bearer for one request as `caller`. */
  mint(caller: ControlCaller): string {
    const bearer = `${PREFIX}${randomBytes(32).toString('base64url')}`;
    this.pending.set(bearer, caller);
    return bearer;
  }

  /** The caller the bearer was made for, once; undefined for anything that came in over a connection. */
  take(bearer: string, req: FastifyRequest): ControlCaller | undefined {
    if (req.raw.socket instanceof Socket) return undefined;
    const caller = this.pending.get(bearer);
    this.pending.delete(bearer);
    return caller;
  }

  /** A run that was never sent leaves nothing behind. */
  discard(bearer: string): void {
    this.pending.delete(bearer);
  }
}
