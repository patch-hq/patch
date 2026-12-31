// The `patch://` links macOS hands the app (spec/05 § Links from other apps). Any app or web
// page can send one, so only these screens are reachable, and none acts until it is touched.
//
//   patch://new-chat?text=<words>  → a new chat, the words (if any) in its message box, unsent
//   patch://chats/<id>             → that chat

// No @patch/wire here: it is an ES module the CommonJS main process cannot require, and the
// packaged app does not carry it (the first-run bundle folds it in; this file is not bundled).
const APP_SCHEME = 'patch://';

/** The in-app path a link from outside Patch opens, or null when it names no screen it may open. */
export function systemLinkPath(link: string): string | null {
  if (!link.startsWith(APP_SCHEME)) return null;
  const path = `/${link.slice(APP_SCHEME.length)}`;
  const { pathname, searchParams } = new URL(path, 'http://patch.local');
  if (pathname === '/new-chat') {
    const text = searchParams.get('text');
    return text === null ? pathname : `${pathname}?text=${encodeURIComponent(text)}`;
  }
  return /^\/chats\/[^/]+$/.test(pathname) && pathname !== '/chats/new' ? pathname : null;
}
