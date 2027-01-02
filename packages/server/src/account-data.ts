// Each account's data in its own folder (spec/01 § Data folder).
//
// The data folder holds two kinds of thing. What belongs to the server itself
// stays at its top: the registry (which names the account and its hosts and
// surfaces), the internal token, the relay identity, the release channel, the
// update request, the admin pairing credential, the announced app build, and
// the diagnostics the server reports to the project (crash reports, the issue
// filer's state). Everything else belongs to the account and lives in
// `accounts/<folder>/`: chat records and the chat index, held and queued
// messages, drafts and attachments, jobs, hooks, settings and secrets, pads,
// artifacts and the rest. `accounts.json` says which folder is which account's.
// The whole data folder stays one self-contained folder (decision 3): moving
// the server is carrying it across.

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';

export const ACCOUNTS_DIR = 'accounts';
export const ACCOUNTS_FILE = 'accounts.json';
/** How many of the upgrades this folder has had (upgrades/index.ts). */
export const UPGRADES_FILE = 'upgrades.json';

/**
 * What stays at the top of the data folder: the server's own files. A temp
 * file one of them leaves mid-write (`registry.json.tmp`) stays with it.
 */
export const SERVER_ENTRIES: ReadonlySet<string> = new Set([
  'registry.json',
  'surface-credentials.json',
  'proving-surfaces.json',
  'key-binding-grace',
  'terminals-recorded',
  'server-secrets.json',
  'internal.token',
  'relay.key',
  'release-channel',
  'update-all.json',
  'admin.credential',
  'announced-apk.json',
  'client-crashes.jsonl',
  'issue-reporting.json',
  'issue-filer-state.json',
  ACCOUNTS_DIR,
  ACCOUNTS_FILE,
  UPGRADES_FILE,
  'local-admin.token',
  'signin-requests.json',
  'voice-firmware-seen',
  'server-move.json',
  'server-move-ended.json',
]);

interface AccountsFile {
  version: 1;
  accounts: Array<{ folder: string; accountId: string | null }>;
}

export function isServerEntryName(name: string): boolean {
  if (SERVER_ENTRIES.has(name)) return true;
  for (const kept of SERVER_ENTRIES) {
    if (name.startsWith(`${kept}.`)) return true;
  }
  return false;
}

/** Write a small JSON file atomically and durably (temp file, fsync, rename). */
export function writeJsonDurable(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  const fd = openSync(tmp, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

function readJson<T>(path: string, what: string): T | null {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(`${what} (${path}) is not readable JSON: ${(err as Error).message}`);
  }
}

function readAccounts(dataDir: string): AccountsFile | null {
  const file = readJson<AccountsFile>(join(dataDir, ACCOUNTS_FILE), ACCOUNTS_FILE);
  if (file === null) return null;
  if (file.version !== 1 || !Array.isArray(file.accounts) || file.accounts.length === 0) {
    throw new Error(`${ACCOUNTS_FILE} in ${dataDir} names no account folder`);
  }
  for (const a of file.accounts) {
    if (typeof a.folder !== 'string' || !/^[a-z0-9]+$/.test(a.folder)) {
      throw new Error(`${ACCOUNTS_FILE} in ${dataDir} has an unusable folder name`);
    }
  }
  return file;
}

/** The account's folder as `accounts.json` names it, or null in a data folder that has none yet. */
export function accountDirOf(dataDir: string): string | null {
  const folder = readAccounts(dataDir)?.accounts[0]?.folder;
  return folder === undefined ? null : join(dataDir, ACCOUNTS_DIR, folder);
}

/** Where the account's artifacts are kept. */
export function artifactsDirOf(accountDir: string): string {
  return process.env['PATCH_ARTIFACTS_DIR'] ?? join(accountDir, 'artifacts');
}

/** The account id the registry holds, if it has one yet. */
export function registryAccountId(dataDir: string): string | null {
  const reg = readJson<{ account?: { accountId?: unknown } | null }>(
    join(dataDir, 'registry.json'),
    'registry.json',
  );
  const id = reg?.account?.accountId;
  return typeof id === 'string' && id !== '' ? id : null;
}

export function mintFolder(): string {
  return randomBytes(6).toString('hex');
}

/**
 * Make sure this data folder is in the per-account layout and return the account's folder: an empty one gets a
 * new account folder, one with accounts.json is opened, and one holding account files without it is refused.
 * Runs before anything else opens a file in the data folder.
 */
export function prepareAccountData(
  dataDir: string,
  log?: Logger,
  /** Names at the top of the data folder that belong to the running server (its listening socket), not the account. */
  serverOwned: readonly string[] = [],
): string {
  const isServerEntry = (name: string): boolean =>
    serverOwned.includes(name) || isServerEntryName(name);
  const accountId = registryAccountId(dataDir);
  const accounts = readAccounts(dataDir);
  if (accounts !== null) return openAccount(dataDir, accounts, accountId, log, isServerEntry);
  const strays = readdirSync(dataDir).filter((name) => !isServerEntry(name));
  if (strays.length > 0) {
    throw new Error(
      `${dataDir} holds account files (${strays.slice(0, 5).join(', ')}) but no ${ACCOUNTS_FILE}; it is not in the per-account layout`,
    );
  }
  const folder = mintFolder();
  mkdirSync(join(dataDir, ACCOUNTS_DIR, folder), { recursive: true, mode: 0o700 });
  writeJsonDurable(join(dataDir, ACCOUNTS_FILE), {
    version: 1,
    accounts: [{ folder, accountId }],
  } satisfies AccountsFile);
  return join(dataDir, ACCOUNTS_DIR, folder);
}

function openAccount(
  dataDir: string,
  accounts: AccountsFile,
  accountId: string | null,
  log: Logger | undefined,
  isServerEntry: (name: string) => boolean,
): string {
  // The server has one account (spec/01 § Account + host registry).
  const entry = accounts.accounts[0] as AccountsFile['accounts'][number];
  if (entry.accountId !== null && accountId !== null && entry.accountId !== accountId) {
    throw new Error(
      `the account folder ${ACCOUNTS_DIR}/${entry.folder} belongs to a different account than this server's registry; refusing to start on another account's data`,
    );
  }
  const dir = join(dataDir, ACCOUNTS_DIR, entry.folder);
  if (!existsSync(dir)) {
    throw new Error(`${ACCOUNTS_FILE} names ${ACCOUNTS_DIR}/${entry.folder}, which does not exist`);
  }
  // Nothing reads account files at the top of the data folder; say so rather than let them pass unnoticed.
  const stray = readdirSync(dataDir).filter((name) => !isServerEntry(name));
  if (stray.length > 0) {
    log?.error(
      { stray },
      `account files at the top of the data folder are not read: the account's data is in ${ACCOUNTS_DIR}/${entry.folder}`,
    );
  }
  if (entry.accountId === null && accountId !== null) {
    // The account was set up after its folder was made: record whose it is.
    writeJsonDurable(join(dataDir, ACCOUNTS_FILE), {
      ...accounts,
      accounts: [{ ...entry, accountId }, ...accounts.accounts.slice(1)],
    } satisfies AccountsFile);
  }
  return dir;
}
