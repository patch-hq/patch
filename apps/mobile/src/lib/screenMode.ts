// This device as a screen (spec/16 § Screens). A screen is the display page
// (`/app/screen.html` on the server) shown full-screen with the screen's own
// device token, so a spare tablet becomes a Patch display. The mode is kept in
// storage: while it is set the app opens straight onto the display, and
// leaving it forgets the token (the screen is then revoked in Settings).

import { screenAddress } from '@patch/wire/device-control';
import { getRoute } from '../config';
import { store } from './credential';

const TOKEN_KEY = 'patch.screenToken.v1';

export function getScreenToken(): string | null {
  const v = store().getString(TOKEN_KEY);
  return v && v.length > 0 ? v : null;
}

export function setScreenToken(token: string): void {
  if (token.length === 0) throw new Error('setScreenToken: refusing to keep an empty token');
  store().set(TOKEN_KEY, token);
}

export function clearScreenToken(): void {
  store().remove(TOKEN_KEY);
}

/**
 * The address the WebView opens. A relayed route has no address a WebView can
 * reach (the relay is carried by this app's own transport), so a screen needs
 * the server directly: it says so rather than showing a blank page.
 */
export function screenUrl(token: string): string {
  const route = getRoute();
  if (route === null) throw new Error('This device is not paired to a server yet');
  if (route.kind !== 'direct') {
    throw new Error('A screen needs a direct connection to the server, not a relay.');
  }
  return screenAddress(route.url, token);
}
