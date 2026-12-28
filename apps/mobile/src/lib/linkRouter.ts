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
//   patch://new-chat               → the new-chat sheet
//   patch://settings/<page>        → a page of the settings registry
//   http(s)://…                    → the browser
//   patch://pair?credential=…      → refused; in a test build, a request to pair, which the user confirms
//
// Kept pure so it is testable without a renderer; src/lib/openLink.ts carries
// a decision out.

import * as Linking from 'expo-linking';
import { settingsPage } from '@patch/wire/settings';
import { parseCredentialLink } from './credentialLink';
import { takesTestLinks } from './testLinks';

export type LinkDecision =
  | { kind: 'screen'; route: string }
  | { kind: 'browser'; url: string }
  /** `server` is the origin of the server the link names, or null when it names none. */
  | { kind: 'pair'; link: string; server: string | null }
  | { kind: 'refused'; reason: string };

const MANAGER_CHAT = 'thread_manager';

/**
 * A chat id is one path segment: nothing that could start a query, a deeper
 * route, or climb out of `/chats/` (the navigator collapses `..`).
 */
const CHAT_ID = /^(?!\.\.?$)[^/\\?#%\s]+$/;

export function chatScreen(chatId: string): string | null {
  return CHAT_ID.test(chatId) ? `/chats/${chatId}` : null;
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
    case 'new-chat':
      return '/new-chat';
    case 'chats':
      if (arg !== undefined) return chatScreen(arg);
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
  if (/^https?:\/\//i.test(url)) return { kind: 'browser', url };
  if (!/^patch:\/\//i.test(url)) {
    return { kind: 'refused', reason: `Patch does not open this kind of link: ${url}` };
  }
  try {
    const pair = parseCredentialLink(url);
    if (pair && !takesTestLinks()) {
      return { kind: 'refused', reason: 'Pair by scanning a code, not from a link' };
    }
    if (pair) return { kind: 'pair', link: url, server: pair.server };
  } catch (e) {
    return { kind: 'refused', reason: (e as Error).message };
  }
  const route = screenOf(url);
  return route === null
    ? { kind: 'refused', reason: `There is no screen at ${url}` }
    : { kind: 'screen', route };
}

const CHAT_LINK = /^(?:patch:\/\/|\/)chats\/(.+)$/;

/** The in-app route for a markdown link to another chat (`/chats/<id>` or `patch://chats/<id>`), else null. */
export function chatLinkRoute(href: string): string | null {
  const m = CHAT_LINK.exec(href);
  return !m || m[1] === 'new' ? null : chatScreen(m[1]!);
}
