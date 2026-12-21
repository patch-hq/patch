// ClaudeAccounts is built at boot and attached to the later services once:
// anything that needs them before then is an error, not a silent no-op.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { createAccountState } from '../src/accounts/accountState.js';
import { ClaudeAccounts, type ClaudeAccountsLate } from '../src/accounts/claudeAccounts.js';

const silent = pino({ level: 'silent' });

function build(): ClaudeAccounts {
  const home = mkdtempSync(join(tmpdir(), 'patch-claude-accounts-'));
  return new ClaudeAccounts({
    logger: silent,
    lifecycle: { own: () => undefined },
    oauthOpts: { storePath: join(home, 'claude-oauth.json') },
    state: createAccountState({ patchHome: home, logger: silent }),
    sdkBackend: 'mock',
    claudeCredentialsPath: undefined,
    credentialOk: true,
    availability: new AccountAvailability({
      path: join(home, 'account-availability.json'),
      logger: { warn: () => {}, error: () => {} },
      now: () => Date.now(),
    }),
  });
}

const late = (): ClaudeAccountsLate => ({
  hostId: 'h1',
  daemon: {} as ClaudeAccountsLate['daemon'],
  outbox: { pending: () => [] },
  settings: { accountStrategy: { claude: 'priority', codex: 'priority' } },
  emit: () => undefined,
  send: () => undefined,
  onCredentialState: () => undefined,
});

describe('ClaudeAccounts attach()', () => {
  it('throws when the report is built before attach', () => {
    expect(() => build().buildReport()).toThrow('used before attach()');
  });

  it('builds the report once attached', () => {
    const claude = build();
    claude.attach(late());
    expect(claude.buildReport()).toMatchObject({
      type: 'host.account',
      hostId: 'h1',
      connected: true,
      accounts: [],
    });
  });

  it('refuses a second attach', () => {
    const claude = build();
    claude.attach(late());
    expect(() => claude.attach(late())).toThrow('attach() called twice');
  });
});
