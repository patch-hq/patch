// A Codex process asks the server for its credential as it starts (spec/10 § Credentials on a host). A server
// that does not answer is its own failure: it reaches the turn as such, and no account is marked for it.

import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAccounts } from '../src/codexAccounts.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import { CredentialUnanswered, type CredentialBroker } from '../src/credentialBroker.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('a process that cannot get its credential in time fails as the server not answering, and marks nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-codex-silent-'));
  dirs.push(root);
  const executable = join(root, 'codex');
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const rl = require('node:readline').createInterface({input:process.stdin});
rl.on('line', line => {
 const m = JSON.parse(line); if (m.id === undefined) return;
 process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');
});`,
    { mode: 0o755 },
  );
  const ledger = new AccountLedger();
  const accounts = new CodexAccounts({ ledger, root, hostId: 'h', onChange: () => {}, executable });
  const silent = new CredentialUnanswered('The server did not hand over the credential in time');
  accounts.attachBroker({
    get: async () => {
      throw silent;
    },
  } as unknown as CredentialBroker);
  await accounts.applyShared([
    { id: 'a', label: 'Sub', kind: 'chatgpt', connected: true, rev: '1' },
  ]);

  await expect(accounts.processClient('a')).rejects.toBe(silent);
  expect(ledger.entries()).toEqual([]);
});
