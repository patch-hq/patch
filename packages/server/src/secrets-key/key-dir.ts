// A folder the operator names (`PATCH_KEY_DIR`) for machines with no key store
// of their own: one file per key, owner-only. It keeps a copy of the data
// folder unreadable; it does not keep the keys from the server's own user.

import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { KeyStoreError, keyFromText, keyToText } from './store.js';
import type { AccountKeyStore } from './store.js';

/** Throws, saying why, unless `keyDir` is fit to hold the keys of the server on `dataDir`. */
export function checkKeyDir(keyDir: string, dataDir: string, uid = process.getuid?.()): void {
  const refuse = (why: string): never => {
    throw new KeyStoreError(`PATCH_KEY_DIR=${keyDir} cannot hold Patch's keys: ${why}.`);
  };
  let real: string;
  try {
    real = realpathSync(keyDir);
  } catch {
    return refuse('it does not exist');
  }
  const stat = statSync(real);
  if (!stat.isDirectory()) refuse('it is not a folder');
  const data = realpathSync(dataDir);
  if (real === data || real.startsWith(data + sep)) {
    refuse(`it is inside the data folder ${data}, so a copy of that folder would carry the keys`);
  }
  if (stat.uid !== uid) refuse(`it is not owned by the user the server runs as (uid ${uid})`);
  if ((stat.mode & 0o077) !== 0) {
    refuse(`others can open it (mode ${(stat.mode & 0o777).toString(8)}, need 700)`);
  }
}

export function keyDirStore(name: string, keyDir: string, dataDir: string): AccountKeyStore {
  checkKeyDir(keyDir, dataDir);
  const file = join(keyDir, `${name}.key`);
  return {
    get() {
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw new KeyStoreError(`${file} could not be read: ${(err as Error).message}`);
      }
      return keyFromText(text);
    },
    set(key) {
      const tmp = `${file}.tmp.${process.pid}`;
      writeFileSync(tmp, keyToText(key), { mode: 0o600 });
      const fd = openSync(tmp, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, file);
    },
  };
}
