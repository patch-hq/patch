// What a sender needs answered before it will send real events.

import type { WebhookAddress, WebhookHandshake } from '@patch/wire/jobs';
import { bodyField, type WebhookRequest } from './source.js';

export interface HandshakeReply {
  contentType: string;
  body: string;
}

/** The answer to an echo request, or undefined when this request is not one. */
export function echoReply(
  handshake: WebhookHandshake | undefined,
  req: WebhookRequest,
): HandshakeReply | undefined {
  if (handshake?.type !== 'echo') return undefined;
  if (bodyField(req.body, handshake.when.field) !== handshake.when.is) return undefined;
  const value = bodyField(req.body, handshake.value);
  if (value === undefined) return undefined;
  if (handshake.reply === 'text') return { contentType: 'text/plain', body: value };
  const key = handshake.value.split('.').pop() as string;
  return { contentType: 'application/json', body: JSON.stringify({ [key]: value }) };
}

/**
 * The secret a request offers an address that has none: taken while the
 * address's handshake window is open, `closed` outside it. Undefined when the
 * request offers none, or the address has its secret and the check decides.
 */
export function offeredSecret(
  address: Pick<WebhookAddress, 'handshake' | 'secret' | 'handshakeUntil'>,
  req: WebhookRequest,
  nowMs: number,
): string | 'closed' | undefined {
  const { handshake } = address;
  if (handshake?.type !== 'saveSecret' || address.secret !== undefined) return undefined;
  const value = bodyField(req.body, handshake.field);
  if (value === undefined || value === '') return undefined;
  return nowMs < (address.handshakeUntil ?? 0) ? value : 'closed';
}
