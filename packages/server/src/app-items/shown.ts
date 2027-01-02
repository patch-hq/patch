// What both of an app's ways to read say in the same words: the caller, the agent's last message, the chat's address.

import type { FastifyRequest } from 'fastify';
import { APP_ITEM_MESSAGE_MAX, headCodePoints } from '@patch/wire';
import type { AppItemStore, StoredApp } from './store.js';

/** The app whose key the request carries. */
export const appOfRequest = (
  store: AppItemStore,
  req: Pick<FastifyRequest, 'headers'>,
): StoredApp | undefined =>
  store.appOf(/^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1]);

export function shownMessage(words: string): string {
  const text = headCodePoints(words, APP_ITEM_MESSAGE_MAX);
  return text === words ? text : `${text}…`;
}

export const originOf = (publicUrl: string): string => publicUrl.replace(/\/+$/, '');

/** Opens the chat in Patch; null on a server with no address of its own. */
export function chatUrl(publicUrl: string, chatId: string): string | null {
  const origin = originOf(publicUrl);
  return origin === '' ? null : `${origin}/app/chats/${encodeURIComponent(chatId)}`;
}
