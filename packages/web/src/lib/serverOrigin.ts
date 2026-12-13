// The address of the Patch server this page talks to. In a browser that is the
// page's own origin. In the desktop app the page is the app's own screens, at
// `patch://app` (spec/05 § Desktop web bundle), so the server's address comes
// from the shell: every request, the sockets, the media a page shows, and the
// pairing codes, install commands, webhook URLs and share links name the
// server, never the app's own address.

import { getDesktopBridge } from './desktopBridge.js';

export function serverOrigin(): string {
  return getDesktopBridge()?.serverOrigin ?? window.location.origin;
}

/**
 * A server path (`/api/...`, `/audio/...`) as the address the page reaches it at.
 * Anything that is not a path (`blob:`, `data:`, an absolute URL) already is one.
 */
export function serverUrl(address: string): string {
  return address.startsWith('/') ? (getDesktopBridge()?.serverOrigin ?? '') + address : address;
}

/** The same, for a WebSocket. */
export function serverWsUrl(path: string): string {
  const bridged = getDesktopBridge()?.serverOrigin;
  const url = bridged === undefined ? window.location : new URL(bridged);
  return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}${path}`;
}
