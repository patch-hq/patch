// What a sender needs answered before it will send real events.

import type { WebhookHandshake } from '@patch/wire/jobs';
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

/** The secret a request offers to save, only while the job has none. */
export function offeredSecret(
  handshake: WebhookHandshake | undefined,
  secret: string | undefined,
  req: WebhookRequest,
): string | undefined {
  if (handshake?.type !== 'saveSecret' || secret !== undefined) return undefined;
  const value = bodyField(req.body, handshake.field);
  return value === '' ? undefined : value;
}
