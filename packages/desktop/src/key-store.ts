// The operating system's key store, and files sealed under the key it holds
// (spec/10 § On the desktop). The key is Electron's `safeStorage` key: a Keychain
// item only this app opens unasked on a Mac, an entry in the login keyring on
// Linux, DPAPI on Windows. What is on disk opens nothing without it.
//
// The synchronous `safeStorage` calls are used on purpose: `getSelectedStorageBackend`
// describes what they seal with, and is how a Linux with no keyring is told apart.

import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, writeSync } from 'node:fs';
import type { SafeStorage } from 'electron';

export interface KeyStore {
  seal(text: string): string;
  /** `file` is where `sealed` was read from, for the error to name. */
  open(sealed: string, file: string): string;
}

/** Throws, in words for the person, where there is no key store: nothing is kept in the clear instead. */
export function osKeyStore(
  safeStorage: Pick<
    SafeStorage,
    'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'
  >,
  platform: NodeJS.Platform,
): KeyStore {
  const unprotected =
    platform === 'linux' &&
    ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
  if (unprotected || !safeStorage.isEncryptionAvailable()) {
    throw new Error(
      platform === 'linux'
        ? 'Patch keeps its sign-in in this computer’s keyring, and there is none it can use. Install and unlock GNOME Keyring or KWallet, then open Patch again.'
        : 'Patch keeps its sign-in in this computer’s key store, and could not open it. Unlock your login keychain, then open Patch again.',
    );
  }
  return {
    seal: (text) => safeStorage.encryptString(text).toString('base64'),
    open: (sealed, file) => {
      try {
        return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
      } catch (e) {
        throw new Error(
          `This computer’s key store did not open Patch’s sign-in (${(e as Error).message}). Open Patch again, and allow it if you are asked. If its key is gone, delete ${file} to set Patch up again.`,
        );
      }
    },
  };
}

/** What a value is sealed for. It is sealed with it, so one file's contents open as nothing else. */
export type Purpose = 'connection' | 'device-key' | 'page-storage';

export const sealAs = (keyStore: KeyStore, purpose: Purpose, text: string): string =>
  keyStore.seal(`${purpose}\n${text}`);

/** The value in `opened`, or null when it was not sealed for `purpose`. */
export const sealedAs = (purpose: Purpose, opened: string): string | null =>
  opened.startsWith(`${purpose}\n`) ? opened.slice(purpose.length + 1) : null;

export function openAs(keyStore: KeyStore, purpose: Purpose, sealed: string, file: string): string {
  const text = sealedAs(purpose, keyStore.open(sealed, file));
  if (text !== null) return text;
  throw new Error(`${file} does not hold what Patch keeps in it. Delete it to set Patch up again.`);
}

/** Write `file` whole or not at all, readable by this user only. */
export function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
