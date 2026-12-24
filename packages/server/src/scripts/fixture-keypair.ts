// The account user keypair the dev/test fixtures sign with. In a real setup it
// lives on the user's side, never in the server's data folder: the server
// refuses to start on a data folder holding files it does not own.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { generateUserKeypair, loadUserIdentity, type UserKeypair } from '@patch/auth';

interface StoredKeypair {
  accountLabel: string;
  publicKey: string;
  privateKey: string;
  createdAt: number;
}

function read(path: string): StoredKeypair {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as StoredKeypair;
  if (loadUserIdentity(parsed.privateKey).publicKey !== parsed.publicKey) {
    throw new Error(`keypair file ${path} corrupted (publicKey mismatch)`);
  }
  return parsed;
}

export function loadKeypair(path: string): UserKeypair {
  if (!existsSync(path)) {
    throw new Error(`no keypair at ${path}: run fixtures:mint-surface-jwt first`);
  }
  const { publicKey, privateKey } = read(path);
  return { publicKey, privateKey };
}

export function loadOrCreateKeypair(path: string, accountLabel: string): UserKeypair {
  if (existsSync(path)) {
    const stored = read(path);
    if (stored.accountLabel !== accountLabel) {
      throw new Error(
        `keypair at ${path} is bound to account="${stored.accountLabel}", refusing to mint for account="${accountLabel}"`,
      );
    }
    return { publicKey: stored.publicKey, privateKey: stored.privateKey };
  }
  const kp = generateUserKeypair();
  const stored: StoredKeypair = { accountLabel, ...kp, createdAt: Date.now() };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(stored, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, path);
  return kp;
}
