// ClaudeAccounts is built at boot and attached to the later services once.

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
