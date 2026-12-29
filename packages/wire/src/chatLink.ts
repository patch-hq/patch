import { addressOrigin } from './pairing.js';

const APP_SCHEME = 'patch://';

/** The address that opens a chat on every surface, and in a message is a link to it (spec/14 § Message links); with a card, that decision card open. */
export function chatLink(chatId: string, cardId?: string): string {
  const link = `${APP_SCHEME}chats/${encodeURIComponent(chatId)}`;
  return cardId === undefined ? link : `${link}?card=${encodeURIComponent(cardId)}`;
}

/** The link to a chat for use outside Patch: its page on `server`, or its app address where no server address is known. */
export function sharedChatLink(chatId: string, server: string | null): string {
  return server === null
    ? chatLink(chatId)
    : new URL(`/app/chats/${encodeURIComponent(chatId)}`, server).href;
}

/**
 * Whether a link an agent wrote may open at all: a web page (which an installed app may answer for)
 * or a place in Patch. Any other scheme hands the agent's text to whatever app claims it.
 */
export const isOpenableLink = (href: string): boolean => /^(https?|patch):\/\//i.test(href);

/** The decision card a link names (`?card=`), or null when it names none. */
export function linkedCardId(href: string): string | null {
  const id = /[?&]card=([^&#]+)/.exec(href)?.[1];
  return id === undefined ? null : decodeURIComponent(id);
}

/**
 * The path inside the app a link names, or null when it leads anywhere else. An app link is
 * `patch://chats/c1`, `/chats/c1`, or the page's address on `server` (`https://<server>/app/chats/c1`).
 */
export function appPath(href: string, server: string | null): string | null {
  if (href.startsWith(APP_SCHEME)) return `/${href.slice(APP_SCHEME.length)}`;
  const origin = addressOrigin(href.replace(/[?#].*$/s, ''));
  if (origin !== null && (server === null || origin !== addressOrigin(server))) return null;
  const path = origin === null ? href : href.replace(/^\w+:\/\/[^/?#]+/, '');
  return /^\/(?!\/)/.test(path) ? path.replace(/^\/app(?=\/)/, '') : null;
}
