// Owns what a greeting says about the server's version: the bundle it serves and whether it is moving.

import { registerServerMoveEvents, type Connection } from '@patch/client';
import { onServerVersion } from '../lib/liveUpdate.js';
import { noteServerBundle } from './clientUpdate.js';

export function registerUpdateEvents(conn: Connection): void {
  conn.onLink({
    // Every deploy restarts the server, so the reconnect delivers the new bundle hash: a changed one stages the update banner.
    authenticated: (ok) => {
      noteServerBundle(ok.webBundleHash);
      onServerVersion(ok.webBundleHash);
    },
  });
  registerServerMoveEvents(conn);
}
