// The phone's one link router (spec/15 § Links). Every URL that reaches the app
// — from the system, a launcher shortcut, a notification, an agent's message or
// a phone.control command — is decided here, and the decision is all a caller
// may act on. A link can open a screen but never act: the screens below are the
// only ones a link reaches, and none of them does anything until it is touched.
//
//   patch:///                      → the app's start (what a launcher open hands over)
//   patch://home                   → the Chats tab
//   patch://chats?view=unread      → the Chats tab on its Unread view
//   patch://chats/<id>             → that chat
//   patch://call?chat=<id>         → that chat (the Manager when none is named)
//   patch://voice-note?chat=<id>   → that chat (the Manager when none is named)
//   patch://new-chat?text=<words>  → the new-chat screen, the words (if any) in its message box, unsent
//   patch://settings/<page>        → a page of the settings registry
//   <this phone's server>/app/chats/<id> → that chat
//   any other http(s)://…          → the browser
//
// Kept pure so it is testable without a renderer; src/lib/openLink.ts carries
// a decision out.

import * as Linking from 'expo-linking';
import { appPath, linkedCardId, sharedChatLink } from '@patch/wire';
import { settingsPage } from '@patch/wire/settings';
import { getRoute } from '../config';

export type LinkDecision =
  | { kind: 'screen'; route: string }
  | { kind: 'browser'; url: string }
  | { kind: 'refused'; reason: string };

const MANAGER_CHAT = 'thread_manager';

/**
 * A chat id is one path segment: nothing that could start a query, a deeper
 * route, or climb out of `/chats/` (the navigator collapses `..`).
 */
const CHAT_ID = /^(?!\.\.?$)[^/\\?#%\s]+$/;

/** The route of a chat the app itself lists; with `cardId`, opened on that decision card. */
export function chatRoute(chatId: string, cardId?: string | null): string {
  return cardId ? `/chats/${chatId}?card=${encodeURIComponent(cardId)}` : `/chats/${chatId}`;
}

export function chatScreen(chatId: string, cardId?: string | null): string | null {
  return CHAT_ID.test(chatId) ? chatRoute(chatId, cardId) : null;
}

function screenOf(url: string): string | null {
  const parsed = Linking.parse(url);
  // `patch://chats/<id>` puts `chats` in the hostname; `patch:///chats/<id>` puts it in the path.
  const [head, arg] = [parsed.hostname ?? '', ...(parsed.path ?? '').split('/')].filter(Boolean);
  const query = parsed.queryParams ?? {};
  switch (head) {
    case undefined:
      return '/';
    case 'home':
      return '/(tabs)/chats';
    case 'new-chat': {
      const text = query['text'];
      return typeof text === 'string' ? `/new-chat?text=${encodeURIComponent(text)}` : '/new-chat';
    }
    case 'chats':
      if (arg !== undefined) return chatScreen(arg, linkedCardId(url));
      return query['view'] === 'unread' ? '/(tabs)/chats?view=unread' : null;
    case 'call':
    case 'voice-note': {
      const chat = query['chat'];
      return chatScreen(typeof chat === 'string' && chat.length > 0 ? chat : MANAGER_CHAT);
    }
    case 'settings':
      return arg !== undefined && settingsPage(arg) ? `/settings/${arg}` : null;
    default:
      return null;
  }
}

export function routeLink(url: string): LinkDecision {
  if (/^https?:\/\//i.test(url)) {
    const chat = chatLinkRoute(url);
    return chat === null ? { kind: 'browser', url } : { kind: 'screen', route: chat };
  }
  // A refused link is named without its query, which can carry a secret.
  const named = url.split(/[?#]/)[0];
  if (!/^patch:\/\//i.test(url)) {
    return { kind: 'refused', reason: `Patch does not open this kind of link: ${named}` };
  }
  const route = screenOf(url);
  return route === null
    ? { kind: 'refused', reason: `There is no screen at ${named}` }
    : { kind: 'screen', route };
}

/** Whether a link would open anything here. */
export const canOpenLink = (url: string): boolean => routeLink(url).kind !== 'refused';

/** The server's own address; a phone on a relay does not know it. */
function serverAddress(): string | null {
  const route = getRoute();
  return route?.kind === 'direct' ? route.url : null;
}

/** The link to a chat for use outside the app. */
export const copiedChatLink = (chatId: string): string => sharedChatLink(chatId, serverAddress());

const CHAT_PATH = /^\/chats\/([^?#]+)/;

/** The in-app route for a link to a chat, in any form `appPath` reads, else null. */
export function chatLinkRoute(href: string): string | null {
  const path = appPath(href, serverAddress());
  const chatId = path === null ? undefined : CHAT_PATH.exec(path)?.[1];
  return chatId === undefined || chatId === 'new' ? null : chatScreen(chatId, linkedCardId(href));
}
