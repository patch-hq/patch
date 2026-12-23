import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAccounts, SIGN_IN_EXPIRED_MESSAGE } from '../src/codexAccounts.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import type { CredentialBroker } from '../src/credentialBroker.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'patch-expired-'));
  dirs.push(root);
  const spawns = join(root, 'spawns');
  const executable = join(root, 'codex');
  writeFileSync(
    executable,
    `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(spawns)}, 'x');
const rl = require('node:readline').createInterface({input:process.stdin});
rl.on('line', line => {
 const m = JSON.parse(line); if (m.id === undefined) return;
 if (m.method === 'account/rateLimits/read') {
  process.stdout.write(JSON.stringify({id:m.id,error:{code:-32603,message:'unexpected status 401 Unauthorized: Provided authentication token is expired (token_expired)'}})+'\\n');
  return;
 }
 let result = {};
 if (m.method === 'account/read') result = {account:{type:'chatgpt', email:'tom@example.com'}};
 process.stdout.write(JSON.stringify({id:m.id,result})+'\\n');
});`,
    { mode: 0o755 },
  );
  const accounts = new CodexAccounts({
    ledger: new AccountLedger(),
    root,
    hostId: 'h',
    onChange: () => {},
    executable,
  });
  accounts.attachBroker({
    get: async () => ({ value: 'token', chatgptAccountId: 'pool' }),
  } as unknown as CredentialBroker);
  const count = () => (existsSync(spawns) ? readFileSync(spawns, 'utf8').length : 0);
  /** The server's account as of `rev`, with a chat's process running on it: the only kind usage is read from. */
  const run = async (rev = '1') => {
    await accounts.applyShared([{ id: 'a', label: 'Sub', kind: 'chatgpt', connected: true, rev }]);
    await accounts.processClient('a');
    await accounts.refresh();
  };
  return { accounts, root, count, run };
}

it('stops reading a token_expired login and flags the account for sign-in', async () => {
  const { accounts, count, run } = setup();
  await run();
  expect(accounts.report().accounts![0]).toMatchObject({
    connected: false,
    needsSignIn: true,
    error: SIGN_IN_EXPIRED_MESSAGE,
  });
  expect(() => accounts.chosen('a', 'chatgpt')).toThrow(/no longer available/);
  for (let i = 0; i < 5; i++) await accounts.refresh();
  expect(count()).toBe(1);
  await accounts.close();
});

it('tries again once the account is signed in again', async () => {
  const { accounts, count, run } = setup();
  await run();
  await run('2');
  expect(count()).toBe(2);
  expect(accounts.report().accounts![0]!.needsSignIn).toBe(true);
  await accounts.close();
});

it('stays expired while the server holds the same sign-in', async () => {
  const { accounts, run } = setup();
  await run();
  await accounts.applyShared([
    { id: 'a', label: 'Sub', kind: 'chatgpt', connected: true, rev: '1' },
  ]);
  expect(accounts.report().accounts![0]).toMatchObject({ connected: false, needsSignIn: true });
  await accounts.close();
});

it('keeps the account sound when only the allowance read fails', async () => {
  const { accounts, root, run } = setup();
  const exe = join(root, 'codex');
  writeFileSync(
    exe,
    readFileSync(exe, 'utf8').replace(
      'unexpected status 401 Unauthorized: Provided authentication token is expired (token_expired)',
      'failed to fetch codex rate limits',
    ),
  );
  await run();
  expect(accounts.report().accounts![0]).toMatchObject({ connected: true });
  expect(accounts.report().accounts![0]!.error).toBeUndefined();
  await accounts.close();
});
