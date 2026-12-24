// Linux: systemd's per-user encrypted credentials (`systemd-creds --user`,
// systemd 256 or newer). The credential is a file outside the data folder that
// only this user on this machine can decrypt.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CommandFailed, KEY_DIR_HINT, KeyStoreError, keyFromText, keyToText } from './store.js';
import type { AccountKeyStore, Run } from './store.js';

const MIN_SYSTEMD = 256;
/** A credential is only decrypted under the name it was made with. */
const NAME = '--name=patch-secrets-key';

function requireSystemd(run: Run): void {
  let out: string;
  try {
    out = run('systemd-creds', ['--version']);
  } catch (err) {
    if (err instanceof CommandFailed && err.status === 'ENOENT') {
      throw new KeyStoreError(
        `This computer has no systemd-creds, so Patch can't keep its keys safe (needs systemd ${MIN_SYSTEMD} or newer). ${KEY_DIR_HINT}`,
      );
    }
    throw err;
  }
  const version = Number(/systemd (\d+)/.exec(out)?.[1]);
  if (!(version >= MIN_SYSTEMD)) {
    throw new KeyStoreError(
      `This computer's Linux is too old to keep Patch's keys safe (needs systemd ${MIN_SYSTEMD} or newer). ${KEY_DIR_HINT}`,
    );
  }
}

function creds(run: Run, verb: 'encrypt' | 'decrypt', input: string): string {
  try {
    return run('systemd-creds', ['--user', verb, NAME, '-', '-'], input);
  } catch (err) {
    throw new KeyStoreError(
      `systemd-creds could not ${verb} Patch's key: ${(err as Error).message} ${KEY_DIR_HINT}`,
    );
  }
}

/** Throws unless this user can make a credential here and read it back. Stores nothing. */
export function checkSystemdCreds(run: Run): void {
  requireSystemd(run);
  const probe = 'patch-key-store-check';
  if (creds(run, 'decrypt', creds(run, 'encrypt', probe)).trim() !== probe) {
    throw new KeyStoreError(`systemd-creds did not give back what it was given. ${KEY_DIR_HINT}`);
  }
}

export function systemdCredsStore(folder: string, keysDir: string, run: Run): AccountKeyStore {
  const file = join(keysDir, `${folder}.cred`);
  let checked = false;
  const ready = (): void => {
    if (checked) return;
    requireSystemd(run);
    checked = true;
  };
  return {
    get() {
      ready();
      if (!existsSync(file)) return undefined;
      return keyFromText(creds(run, 'decrypt', readFileSync(file, 'utf8')));
    },
    set(key) {
      ready();
      mkdirSync(keysDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp.${process.pid}`;
      writeFileSync(tmp, creds(run, 'encrypt', keyToText(key)), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}
