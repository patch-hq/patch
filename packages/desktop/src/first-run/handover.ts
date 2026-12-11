// This Mac's server has moved to another machine (spec/11 § Moving the server).
// The old server writes `handed-over` into its data folder, durably, before it
// stops: that file is the one fact the app reads. From then on the app turns the
// Mac's server agent off (it must not start again at login) and reaches the
// server where it now is, through the relay, like any server it does not host.

import { existsSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import { channelFor, fromBase64Url, identityFromSecret, toBase64Url } from '@patch/relay';
import type { SavedConnection } from './connection.js';

const MARKER = 'server-move.json';

/** Whether the data folder says its server has handed over to another machine. */
export function handedOver(dataDir: string): boolean {
  const file = join(dataDir, MARKER);
  if (!existsSync(file)) return false;
  const m = JSON.parse(readFileSync(file, 'utf8')) as { role?: unknown; state?: unknown };
  return m.role === 'source' && m.state === 'handed-over';
}

export interface Repoint {
  dataDir: string;
  /** The relay this Mac's server was reached through. */
  relayUrl: string;
  freePort(): Promise<number>;
  /** Stop the Mac's server agent and keep it from starting again. */
  turnOff(): Promise<void>;
  save(saved: SavedConnection): void;
}

/**
 * A remembered local connection after a hand-over: the agent turned off and the
 * connection saved as a relay one, with the same credential (the account moved
 * with its data). Null while the local server is still the server.
 */
export async function repointAfterHandover(
  saved: SavedConnection,
  d: Repoint,
): Promise<SavedConnection | null> {
  if (saved.connection.mode !== 'local' || !handedOver(d.dataDir)) return null;
  await d.turnOff();
  const identity = identityFromSecret(
    fromBase64Url(readFileSync(join(d.dataDir, 'relay.key'), 'utf8').trim()),
  );
  const moved: SavedConnection = {
    credential: saved.credential,
    connection: {
      mode: 'relay',
      relay: {
        url: d.relayUrl,
        channel: channelFor(identity.publicKey),
        serverKey: toBase64Url(identity.publicKey),
      },
      port: await d.freePort(),
    },
  };
  d.save(moved);
  return moved;
}

/** Call `onHandover` once, when the marker says so: at once if it already does, else when the file changes. */
export function watchHandover(dataDir: string, onHandover: () => void): () => void {
  let done = false;
  const check = (): void => {
    if (done || !handedOver(dataDir)) return;
    done = true;
    watcher.close();
    onHandover();
  };
  const watcher = watch(dataDir, (_event, name) => {
    if (name === null || name === MARKER) check();
  });
  check();
  return () => {
    done = true;
    watcher.close();
  };
}
