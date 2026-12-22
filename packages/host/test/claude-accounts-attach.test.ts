// ClaudeAccounts is built at boot and attached to the later services once:
// anything that needs them before then is an error, not a silent no-op.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { writePatchStore } from '@patch/auth';
import { describe, expect, it } from 'vitest';
import { createAccountState } from '../src/accounts/accountState.js';
import { ClaudeAccounts, type ClaudeAccountsLate } from '../src/accounts/claudeAccounts.js';

const silent = pino({ level: 'silent' });

function build(state?: ReturnType<typeof createAccountState>, storePath?: string): ClaudeAccounts {
  const home = mkdtempSync(join(tmpdir(), 'patch-claude-accounts-'));
  return new ClaudeAccounts({
    logger: silent,
    lifecycle: { own: () => undefined },
    oauthOpts: { storePath: storePath ?? join(home, 'claude-oauth.json') },
    state: state ?? createAccountState({ patchHome: home, logger: silent }),
    sdkBackend: 'mock',
    claudeCredentialsPath: undefined,
    credentialOk: true,
  });
}

const late = (): ClaudeAccountsLate => ({
  hostId: 'h1',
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

  it('names where an Automatic chat starts: the first account with credit, not the stored active one', () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-claude-starts-on-'));
    const storePath = join(home, 'claude-oauth.json');
    writePatchStore(
      {
        accounts: [
          { id: 'work', label: 'work', credential: { accessToken: 'tok-w' } },
          { id: 'default', label: 'Default', credential: { accessToken: 'tok-d' } },
        ],
        activeAccountId: 'work',
      },
      { storePath },
    );
    const state = createAccountState({ patchHome: home, logger: silent });
    const claude = build(state, storePath);
    state.directory.register('claude', { held: () => claude.held(), strategy: () => 'priority' });
    claude.attach(late());
    expect(claude.buildReport().activeAccountId).toBe('work');
    state.ledger.mark('work', { kind: 'limit', source: 'refusal', reason: 'weekly limit' });
    expect(claude.buildReport().activeAccountId).toBe('default');
  });
});
