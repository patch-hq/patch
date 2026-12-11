// An in-memory stand-in for the platform key store, so no test touches the real
// Keychain or a systemd credential. Keys are held per account folder path, so a
// service started again on the same folder finds the key it made.

import type { AccountKeyStore } from '../../src/secrets-key/index.js';

const held = new Map<string, Buffer>();

export function memoryKeyStore(accountDir: string): AccountKeyStore {
  return {
    get: () => held.get(accountDir),
    set: (key) => void held.set(accountDir, key),
  };
}

/** Forget the key of an account folder, as a restored backup without it would. */
export function forgetKey(accountDir: string): void {
  held.delete(accountDir);
}
