// Who is calling the control socket (spec/02 § Control IPC): the host user's own
// CLI, holding `local.key`, or one chat's agent, holding that chat's token.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Socket } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { HOST_CALLER_ID } from '@patch/wire';
import { refuse } from './refusal.js';

export type ControlCaller =
  | { kind: 'host' }
  | {
      kind: 'chat';
      chatId: string;
      /** A restricted turn started what calls, whatever the chat is doing now. */
      restricted?: true;
      /** The host is running what the person allowed (`permission/late.ts`): the approval it holds. */
      approvalId?: string;
    };

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the control socket's auth hook on every route but `/healthz`. */
    controlCaller?: ControlCaller;
  }
}

const PREFIX = 'chat.';

/** A chat's bearer, for what a restricted turn starts or for the rest; a chat that may not call has none. */
export type ChatTokenFor = (chatId: string, restricted: boolean) => string | undefined;

/**
 * One chat's bearer. Epoch 0 signs the id alone, as running agents' tokens from before epochs do. What a
 * restricted turn starts holds another, so that it stays restricted for as long as it runs.
 */
export function chatToken(secret: Buffer, chatId: string, epoch = 0, restricted = false): string {
  const plain = epoch === 0 ? chatId : `${chatId}\u0000${epoch}`;
  const signed = restricted ? `${chatId}\u0000${epoch}\u0000restricted` : plain;
  return `${PREFIX}${chatId}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
}

export const sameText = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** The caller a bearer proves, or undefined for one that proves nothing. */
export function callerFromBearer(
  bearer: string,
  known: { localKey: string; chatTokenFor: ChatTokenFor },
): ControlCaller | undefined {
  if (!bearer.startsWith(PREFIX)) {
    return sameText(bearer, known.localKey) ? { kind: 'host' } : undefined;
  }
  const chatId = bearer.slice(PREFIX.length, bearer.lastIndexOf('.'));
  const holds = (restricted: boolean): boolean => {
    const token = known.chatTokenFor(chatId, restricted);
    return token !== undefined && sameText(bearer, token);
  };
  if (holds(true)) return { kind: 'chat', chatId, restricted: true };
  return holds(false) ? { kind: 'chat', chatId } : undefined;
}

export function callerOf(req: FastifyRequest): ControlCaller {
  if (!req.controlCaller)
    throw new Error(`control: ${req.method} ${req.url} reached without a caller`);
  return req.controlCaller;
}

/** The calling chat's id, on a route that only a chat can call. */
export function callerChat(req: FastifyRequest): string {
  const caller = callerOf(req);
  if (caller.kind !== 'chat') {
    throw refuse(
      403,
      'chat_only',
      'this route acts on the calling chat, and the caller is not one',
    );
  }
  return caller.chatId;
}

const SERVER = 'http://server';

/**
 * The path a caller asks the server for, read once: what is checked here is what is sent, so the
 * server cannot read another route out of the same text. Anything that names a server is refused.
 */
export function serverPath(path: string): URL {
  const url = URL.canParse(path, SERVER) ? new URL(path, SERVER) : null;
  if (url === null || path.startsWith('//') || url.origin !== SERVER) {
    throw refuse(400, 'invalid_path', `not a path on the server: ${path}`);
  }
  return url;
}

/** What a call relayed to the server says of who asks: the chat, when an agent asks. */
export function askingChat(req: FastifyRequest): { chatId?: string } {
  const caller = callerOf(req);
  return caller.kind === 'chat' ? { chatId: caller.chatId } : {};
}

/** The caller as the id a relay or a rate limit names it by. */
export function callerId(req: FastifyRequest): string {
  const caller = callerOf(req);
  return caller.kind === 'chat' ? caller.chatId : HOST_CALLER_ID;
}

/** The one caller that is not on the socket: the host running a request a person allowed after its call had gone
 * (`permission/late.ts`). Its bearer is made in memory for that one run, taken by it once, and honoured only on a
 * request made in this process, so nothing that reaches the socket can use it. */
const REPLAY_PREFIX = 'replay.';

export const isReplayBearer = (bearer: string): boolean => bearer.startsWith(REPLAY_PREFIX);

export class Replays {
  private readonly pending = new Map<string, ControlCaller>();

  /** A bearer for one request as `caller`. */
  mint(caller: ControlCaller): string {
    const bearer = `${REPLAY_PREFIX}${randomBytes(32).toString('base64url')}`;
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
