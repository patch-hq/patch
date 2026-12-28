import { addressOrigin } from './pairing.js';

const APP_SCHEME = 'patch://';

/** The address that opens a chat on every surface, and in a message is a link to it (spec/14 § Message links). */
export function chatLink(chatId: string): string {
  return `${APP_SCHEME}chats/${encodeURIComponent(chatId)}`;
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
