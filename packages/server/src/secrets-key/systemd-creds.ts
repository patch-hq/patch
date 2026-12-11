// Linux: systemd's per-user encrypted credentials (`systemd-creds --user`,
// systemd 256 or newer). The credential is a file outside the data folder that
// only this user on this machine can decrypt.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CommandFailed, KeyStoreError, keyFromText, keyToText } from './store.js';
import type { AccountKeyStore, Run } from './store.js';

const MIN_SYSTEMD = 256;
/** A credential is only decrypted under the name it was made with. */
const NAME = '--name=patch-secrets-key';

export function systemdCredsStore(folder: string, keysDir: string, run: Run): AccountKeyStore {
  const file = join(keysDir, `${folder}.cred`);
  let checked = false;
  const ready = (): void => {
    if (checked) return;
    let out: string;
    try {
      out = run('systemd-creds', ['--version']);
    } catch (err) {
      if (err instanceof CommandFailed && err.status === 'ENOENT') {
        throw new KeyStoreError(
          `This computer has no systemd-creds, so Patch can't keep its keys safe (needs systemd ${MIN_SYSTEMD} or newer).`,
        );
      }
      throw err;
    }
    const version = Number(/systemd (\d+)/.exec(out)?.[1]);
    if (!(version >= MIN_SYSTEMD)) {
      throw new KeyStoreError(
        `This computer's Linux is too old to keep Patch's keys safe (needs systemd ${MIN_SYSTEMD} or newer).`,
      );
    }
    checked = true;
  };
  const creds = (verb: 'encrypt' | 'decrypt', input: string): string => {
    try {
      return run('systemd-creds', ['--user', verb, NAME, '-', '-'], input);
    } catch (err) {
      throw new KeyStoreError(
        `systemd-creds could not ${verb} Patch's key: ${(err as Error).message}`,
      );
    }
  };
  return {
    get() {
      ready();
      if (!existsSync(file)) return undefined;
      return keyFromText(creds('decrypt', readFileSync(file, 'utf8')));
    },
    set(key) {
      ready();
      mkdirSync(keysDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp.${process.pid}`;
      writeFileSync(tmp, creds('encrypt', keyToText(key)), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}
