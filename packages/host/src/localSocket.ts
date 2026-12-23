// The host's local listeners are Unix sockets in one folder only its user can open (spec/02 §
// Local listeners). A port on 127.0.0.1 is anybody's on the machine: another user could take it
// first and be handed the microphone, or dial it and be the user.

import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import type { Server } from 'node:net';
import { dirname, join } from 'node:path';
import { privateDir } from '@patch/wire/private-dir';

/** The longest path a Unix socket address holds (macOS; Linux allows a little more). */
const MAX_SOCKET_PATH_BYTES = 103;

/** Where the listener `name` lives. */
export const localSocketPath = (patchHome: string, name: string): string =>
  join(patchHome, 'run', `${name}.sock`);

/**
 * Makes `path` ready to be listened on: its folder private to this user, and the socket an earlier
 * process left there gone. Anything else found there is not ours to delete.
 */
export function prepareSocket(path: string): void {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `${path} is too long for a Unix socket (at most ${MAX_SOCKET_PATH_BYTES} bytes): use a shorter PATCH_HOME`,
    );
  }
  privateDir(dirname(dirname(path)));
  privateDir(dirname(path));
  let found;
  try {
    found = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  if (!found.isSocket()) throw new Error(`refusing to remove ${path}: it is not a socket`);
  unlinkSync(path);
}

/** Puts `server` on the socket at `path`, readable and writable by its owner alone. */
export async function listenOnSocket(server: Server, path: string): Promise<void> {
  prepareSocket(path);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  chmodSync(path, 0o600);
}

/** The address `ws` dials for the server on the socket at `path`; a request path goes after it. */
export const socketWsUrl = (path: string): string => `ws+unix:${path}:`;
