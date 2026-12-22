// macOS: the login Keychain, through the `security` tool. An item made by
// `security` is readable by `security` again without a prompt, which is how a
// server running under launchd reads it.

import { CommandFailed, KeyStoreError, keyFromText, keyToText } from './store.js';
import type { AccountKeyStore, Run } from './store.js';

export const KEYCHAIN_SERVICE = 'io.github.patch-hq.server';
/** `security`'s exit code for "the item could not be found". */
const NOT_FOUND = 44;

export function keychainStore(folder: string, run: Run): AccountKeyStore {
  const fail = (what: string, err: unknown): never => {
    if (err instanceof CommandFailed && err.status === 'ENOENT') {
      throw new KeyStoreError("This Mac has no Keychain tool, so Patch can't keep its keys safe.");
    }
    throw new KeyStoreError(
      `The Keychain would not ${what} Patch's key: ${(err as Error).message}`,
    );
  };
  return {
    get() {
      try {
        const out = run('security', [
          'find-generic-password',
          '-s',
          KEYCHAIN_SERVICE,
          '-a',
          folder,
          '-w',
        ]);
        return keyFromText(out);
      } catch (err) {
        if (err instanceof CommandFailed && err.status === NOT_FOUND) return undefined;
        if (err instanceof KeyStoreError) throw err;
        return fail('give up', err);
      }
    },
    set(key) {
      // On stdin, so the key is never in the process list. `security -i` exits 0 whatever its command did.
      const quoted = (v: string): string => `"${v.replace(/[\\"]/g, '\\$&')}"`;
      const hex = Buffer.from(keyToText(key), 'utf8').toString('hex');
      try {
        run(
          'security',
          ['-i'],
          `add-generic-password -U -s ${quoted(KEYCHAIN_SERVICE)} -a ${quoted(folder)} -X ${quoted(hex)}\n`,
        );
      } catch (err) {
        fail('keep', err);
      }
      if (!this.get()?.equals(key)) {
        throw new KeyStoreError("The Keychain did not keep Patch's key.");
      }
    },
  };
}
