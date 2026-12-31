// The `patch://` links macOS hands the app (spec/05 § Links from other apps). Any app or web
// page can send one, so only these screens are reachable, and none acts until it is touched.
//
//   patch://new-chat?text=<words>  → a new chat, the words (if any) in its message box, unsent
//   patch://chats/<id>             → that chat

import { appPath } from '@patch/wire';

/** The in-app path a link from outside Patch opens, or null when it names no screen it may open. */
export function systemLinkPath(link: string): string | null {
  const path = appPath(link, null);
  if (path === null) return null;
  const { pathname, searchParams } = new URL(path, 'http://patch.local');
  if (pathname === '/new-chat') {
    const text = searchParams.get('text');
    return text === null ? pathname : `${pathname}?text=${encodeURIComponent(text)}`;
  }
  return /^\/chats\/[^/]+$/.test(pathname) && pathname !== '/chats/new' ? pathname : null;
}
