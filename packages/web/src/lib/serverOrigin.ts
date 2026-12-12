// The address of the Patch server this page talks to. In a browser that is the
// page's own origin. In the desktop app the page is served from the app's own
// screens on a loopback address (spec/05 § Desktop web bundle), so the server's
// address comes from the shell: pairing codes, install commands, webhook URLs
// and share links must name the server, never that loopback address.

import { getDesktopBridge } from './desktopBridge.js';

export function serverOrigin(): string {
  return getDesktopBridge()?.serverOrigin ?? window.location.origin;
}
