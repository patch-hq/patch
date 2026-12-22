// Where an account's secrets key is kept: outside the data folder, so a copy or
// backup of the data folder cannot be read. One store per account folder.

import { execFileSync } from 'node:child_process';

export interface AccountKeyStore {
  /** The key, or `undefined` when none was ever stored. Throws when the store cannot be read. */
  get(): Buffer | undefined;
  set(key: Buffer): void;
}

/** The platform cannot keep a key safely, or would not give it up. The message is for the person. */
export class KeyStoreError extends Error {}

/** What a machine with no key store of its own is told to provide. */
export const KEY_DIR_HINT =
  "To run Patch here, set PATCH_KEY_DIR to a folder outside the data folder that only the server's user can open; the keys are then kept there as files.";

/** A command that did not succeed: `status` is its exit code, or `'ENOENT'` when it is not installed. */
export class CommandFailed extends Error {
  constructor(
    readonly status: number | string,
    readonly stderr: string,
  ) {
    super(stderr || `exit ${status}`);
  }
}

/** Run a command, give it `input` on stdin, answer its stdout; throws `CommandFailed`. */
export type Run = (cmd: string, args: string[], input?: string) => string;

export const run: Run = (cmd, args, input) => {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(input !== undefined ? { input } : {}),
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { status?: number; stderr?: string };
    throw new CommandFailed(e.code === 'ENOENT' ? 'ENOENT' : (e.status ?? -1), e.stderr ?? '');
  }
};

/** A key as text and back; a stored value that is not 32 bytes is not a key. */
export const keyToText = (key: Buffer): string => key.toString('base64');
export function keyFromText(text: string): Buffer {
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) throw new KeyStoreError('The stored key is not a key.');
  return key;
}
