import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import pino from 'pino';
import { openStore, type Store } from '../../src/store.js';
export { message, row } from './rows.js';

const quiet = pino({ level: 'silent' });
const opened: Store[] = [];
const folders: string[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((s) => s.close()));
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
});

/** A fresh account folder, removed after the test. */
export function accountFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'patch-account-'));
  mkdirSync(join(dir, 'chat-logs'), { recursive: true });
  folders.push(dir);
  return dir;
}

/** The account's store as the server opens it, with one reader thread; closed after the test. */
export async function testStore(
  accountDir = accountFolder(),
  now?: () => number,
): Promise<Store & { accountDir: string }> {
  const store = await openStore({ accountDir, logger: quiet, readers: 1, ...(now ? { now } : {}) });
  opened.push(store);
  return Object.assign(store, { accountDir });
}

/** Closes a store and its folder now, for a test that opens several. */
export async function releaseStore(store: Store & { accountDir: string }): Promise<void> {
  opened.splice(opened.indexOf(store), 1);
  await store.close();
  rmSync(store.accountDir, { recursive: true, force: true });
}
