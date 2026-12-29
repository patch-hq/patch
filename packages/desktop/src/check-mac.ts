// The device check on a Mac: a Secure Enclave key, used through the `patch-check` helper
// (native/patch-check). The helper holds nothing: it is given the key's sealed blob on stdin
// with each request, and the blob lives in one file in the app's data folder, which only this
// Mac's enclave can use. NO FALLBACK: a file that cannot be read is an error, never a new key.

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeWhole } from './key-store';
import type { CheckBackend, CheckStatus } from './check-backend';

export const checkKeyFile = (userData: string): string => join(userData, 'check-key');

/** What the helper answers, one JSON object (native/patch-check/main.swift). */
export interface HelperAnswer {
  status?: string;
  blob?: string;
  signature?: string;
  publicKey?: string;
  cancelled?: true;
  locked?: true;
  unsupported?: true;
  error?: string;
}

export type HelperRun = (
  op: 'status' | 'enroll' | 'sign',
  request?: { blob: string; message: string; what: string; interactive?: boolean },
) => Promise<HelperAnswer>;

export function runHelper(binary: string): HelperRun {
  return (op, request) =>
    new Promise((resolve, reject) => {
      const child = execFile(binary, [op], { encoding: 'utf8' }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`The check helper failed: ${stderr.trim() || err.message}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as HelperAnswer);
        } catch {
          reject(
            new Error(`The check helper answered something unreadable: ${stdout.slice(0, 200)}`),
          );
        }
      });
      // The message and title go in on stdin, not the command line, where `ps` would list them.
      child.stdin?.end(request ? JSON.stringify(request) : '');
    });
}

/** The saved key's blob, or null when none has been made on this Mac. */
export function readCheckKey(file: string): string | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(
      `Patch could not read its check key at ${file} (${(e as Error).message}). It will not make a new one over it.`,
    );
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    throw new Error(
      `${file} is not a check key. Patch will not make a new one over it; delete the file to start again.`,
    );
  }
  return text;
}

const LOCKED = 'This Mac is locked. Unlock it, then try again.';
const UNSUPPORTED = 'This Mac cannot keep a check key: it has no Secure Enclave.';

export function macCheck(deps: { run: HelperRun; keyFile: string }): CheckBackend {
  const { run, keyFile } = deps;
  const refuse = (a: HelperAnswer): never => {
    if (a.locked) throw new Error(LOCKED);
    if (a.unsupported) throw new Error(UNSUPPORTED);
    throw new Error(a.error ?? 'The check helper gave an answer Patch does not know.');
  };
  return {
    kind: 'p256',
    async status(): Promise<CheckStatus> {
      const a = await run('status');
      if (a.status === 'ready') return 'ready';
      if (a.locked) return 'locked';
      if (a.unsupported) return 'unsupported';
      return refuse(a);
    },
    async sign(message, what) {
      let blob = readCheckKey(keyFile);
      if (blob === null) {
        const made = await run('enroll');
        if (typeof made.blob !== 'string') return refuse(made);
        writeWhole(keyFile, made.blob);
        blob = made.blob;
      }
      const a = await run('sign', { blob, message, what });
      if (a.cancelled) return 'cancelled';
      if (typeof a.signature === 'string' && typeof a.publicKey === 'string') {
        return { signature: a.signature, publicKey: a.publicKey };
      }
      return refuse(a);
    },
  };
}
