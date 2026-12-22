// Wires the `patch://` scheme (app-scheme.ts) into Electron. The scheme has to
// be declared before the app is ready; the handler is attached once it is.

import { protocol } from 'electron';
import { answerAppRequest, APP_SCHEME } from './app-scheme';
import type { BundleStore } from './store';

/**
 * Standard + secure so the page has a real origin of its own (storage, fetch,
 * workers, microphone); `corsEnabled` so its calls to the Patch server are
 * ordinary cross-origin requests the server answers; `stream` so audio and
 * video play from it.
 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

/** `policy` is the Content-Security-Policy the screens run under. */
export function serveApp(store: BundleStore, policy: string): void {
  protocol.handle(APP_SCHEME, (request) => answerAppRequest(store, request.url, policy));
}
