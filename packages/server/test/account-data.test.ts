// Each account's data in its own folder (spec/01 § Data folder). Real files on disk.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACCOUNTS_DIR, ACCOUNTS_FILE, prepareAccountData } from '../src/account-data.js';

const ACCOUNT_ID = 'acct-public-key';

/** The server's own files, which stay at the top. */
const SERVER_FILES: Record<string, string> = {
  'registry.json': JSON.stringify({ account: { accountId: ACCOUNT_ID } }),
  'internal.token': 't'.repeat(32),
  'relay.key': 'relay',
  'release-channel': 'stable\n',
  'local-admin.token': 'admin',
  'signin-requests.json': '[]',
  'voice-firmware-seen': '1',
};

function write(root: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
}

const logger = () => {
  const errors: unknown[] = [];
  return {
    errors,
    log: { error: (o: unknown) => void errors.push(o), warn: () => {}, info: () => {} } as never,
  };
};

describe('account data folders', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-acct-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('a new server gets an empty account folder, and the same one on every start', () => {
    const first = prepareAccountData(dir);
    expect(statSync(first).isDirectory()).toBe(true);
    expect(first.startsWith(join(dir, ACCOUNTS_DIR))).toBe(true);
    expect(prepareAccountData(dir)).toBe(first);
  });

  it('takes the server files and a name the running server holds open (its socket) as its own', () => {
    write(dir, SERVER_FILES);
    writeFileSync(join(dir, 'p.sock'), '');
    const { errors, log } = logger();
    const account = prepareAccountData(dir, log, ['p.sock']);
    expect(prepareAccountData(dir, log, ['p.sock'])).toBe(account);
    expect(errors).toEqual([]);
    expect(existsSync(join(account, 'p.sock'))).toBe(false);
  });

  it('refuses a data folder that holds account files but no accounts.json', () => {
    writeFileSync(join(dir, 'chat-index.jsonl'), '');
    expect(() => prepareAccountData(dir)).toThrow(/not in the per-account layout/);
  });

  it('records the account once the registry has one', () => {
    prepareAccountData(dir);
    write(dir, SERVER_FILES);
    prepareAccountData(dir);
    const file = JSON.parse(readFileSync(join(dir, ACCOUNTS_FILE), 'utf8')) as {
      accounts: Array<{ accountId: string | null }>;
    };
    expect(file.accounts[0]!.accountId).toBe(ACCOUNT_ID);
  });

  it('says so when account files turn up at the top of the data folder', () => {
    prepareAccountData(dir);
    writeFileSync(join(dir, 'chat-index.jsonl'), '{}\n');
    const { errors, log } = logger();
    prepareAccountData(dir, log);
    expect(errors).toMatchObject([{ stray: ['chat-index.jsonl'] }]);
  });

  it('refuses to start when the account folder it names is gone', () => {
    const folder = prepareAccountData(dir);
    rmSync(folder, { recursive: true });
    expect(() => prepareAccountData(dir)).toThrow(/does not exist/);
  });

  it("refuses to start on another account's folder", () => {
    write(dir, SERVER_FILES);
    prepareAccountData(dir);
    writeFileSync(
      join(dir, 'registry.json'),
      JSON.stringify({ account: { accountId: 'someone-else' } }),
    );
    expect(() => prepareAccountData(dir)).toThrow(/different account/);
  });
});
