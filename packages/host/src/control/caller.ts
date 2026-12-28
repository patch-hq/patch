// Who is calling the control socket (spec/02 § Control IPC): the host user's own
// CLI, holding `local.key`, or one chat's agent, holding that chat's token.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { HOST_CALLER_ID } from '@patch/wire';
import { refuse } from './refusal.js';

export type ControlCaller = { kind: 'host' } | { kind: 'chat'; chatId: string };

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the control socket's auth hook on every route but `/healthz`. */
    controlCaller?: ControlCaller;
  }
}

const PREFIX = 'chat.';

const mac = (secret: Buffer, chatId: string): Buffer =>
  createHmac('sha256', secret).update(chatId).digest();

/** One chat's bearer. Derived from the host's secret, so nothing is kept per chat. */
export function chatToken(secret: Buffer, chatId: string): string {
  return `${PREFIX}${chatId}.${mac(secret, chatId).toString('base64url')}`;
}

const sameText = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** The caller a bearer proves, or undefined for one that proves nothing. */
export function callerFromBearer(
  bearer: string,
  keys: { localKey: string; secret: Buffer },
): ControlCaller | undefined {
  if (!bearer.startsWith(PREFIX)) {
    return sameText(bearer, keys.localKey) ? { kind: 'host' } : undefined;
  }
  const end = bearer.lastIndexOf('.');
  const chatId = bearer.slice(PREFIX.length, end);
  if (chatId.length === 0) return undefined;
  const given = Buffer.from(bearer.slice(end + 1), 'base64url');
  const expected = mac(keys.secret, chatId);
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? { kind: 'chat', chatId }
    : undefined;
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
