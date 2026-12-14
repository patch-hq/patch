// Each account's data in its own folder (spec/01 § Data folder). Real files on disk.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAccountData } from '../src/account-data.js';

const ACCOUNT_ID = 'acct-public-key';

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
    expect(first.startsWith(join(dir, 'accounts'))).toBe(true);
    expect(prepareAccountData(dir)).toBe(first);
  });

  it('records the account once the registry has one', () => {
    prepareAccountData(dir);
    writeFileSync(
      join(dir, 'registry.json'),
      JSON.stringify({ account: { accountId: ACCOUNT_ID } }),
    );
    prepareAccountData(dir);
    const file = JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8')) as {
      accounts: Array<{ accountId: string | null }>;
    };
    expect(file.accounts[0]!.accountId).toBe(ACCOUNT_ID);
  });

  it('refuses to start when the account folder it names is gone', () => {
    const folder = prepareAccountData(dir);
    rmSync(folder, { recursive: true });
    expect(() => prepareAccountData(dir)).toThrow(/does not exist/);
  });

  it("refuses to start on another account's folder", () => {
    prepareAccountData(dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'registry.json'), JSON.stringify({ account: { accountId: 'a' } }));
    prepareAccountData(dir);
    writeFileSync(
      join(dir, 'registry.json'),
      JSON.stringify({ account: { accountId: 'someone-else' } }),
    );
    expect(() => prepareAccountData(dir)).toThrow(/different account/);
  });
});
