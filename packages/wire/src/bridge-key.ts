// Node only. The relay bridge (@patch/relay/bridge) is a port on 127.0.0.1, which is anybody's on
// this machine, so it answers only a caller holding the key made when it started. Other processes of
// the same user read that key from a file in the private run folder; it is never an argument.

import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateDir } from './private-dir.js';

export const BRIDGE_KEY_HEADER = 'x-patch-bridge';

export const newBridgeKey = (): { header: string; value: string } => ({
  header: BRIDGE_KEY_HEADER,
  value: randomBytes(32).toString('base64url'),
});

export const bridgeKeyFile = (patchHome: string, port: number): string =>
  join(patchHome, 'run', `bridge-${port}.key`);

/** Records the key of the bridge this process is listening with on `port`. */
export function publishBridgeKey(patchHome: string, port: number, value: string): void {
  privateDir(patchHome);
  privateDir(join(patchHome, 'run'));
  const file = bridgeKeyFile(patchHome, port);
  writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, value }), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * What a request to `url` must carry: the key, when a bridge of this user listens there. Throws
 * when the bridge that did has gone, so nothing sends a credential to whoever took its port since.
 */
export function bridgeHeaders(url: string, patchHome: string): Record<string, string> {
  const { hostname, port } = new URL(url);
  if (hostname !== '127.0.0.1' || port === '') return {};
  const file = bridgeKeyFile(patchHome, Number(port));
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  const { pid, value } = JSON.parse(raw) as { pid: number; value: string };
  if (!alive(pid)) {
    throw new Error(
      `the relay bridge on port ${port} is not running, so nothing is sent there (remove ${file} if that port is no longer a bridge)`,
    );
  }
  return { [BRIDGE_KEY_HEADER]: value };
}

const patched = new Set<string>();

/** Makes this process's `fetch` carry the key to any bridge published under `patchHome`. */
export function addBridgeKeyToFetch(patchHome: string): void {
  if (patched.has(patchHome)) return;
  patched.add(patchHome);
  const plain = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const extra = bridgeHeaders(url, patchHome);
    if (Object.keys(extra).length === 0) return plain(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    for (const [name, value] of Object.entries(extra)) headers.set(name, value);
    return plain(input, { ...init, headers });
  };
}
