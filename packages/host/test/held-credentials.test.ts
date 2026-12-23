// A host holds no credential at rest (spec/10 § Credentials on a host): the first
// snapshot from a server that holds them replaces a stored token, a token is asked
// for as it is used, and an ask made while offline waits for the server.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { writePatchStore } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountState } from '../src/accounts/accountState.js';
import { ClaudeAccounts } from '../src/accounts/claudeAccounts.js';
import { CredentialBroker } from '../src/credentialBroker.js';
import { ClaudeAccountEnv, withAccountEnv } from '../src/claudeAccountEnv.js';
import { overlayClaudeSettings } from '../src/claudeSettingsOverlay.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';
import { localSocketPath } from '../src/localSocket.js';
import { SharedMcpPool } from '../src/sharedMcp.js';

const silent = pino({ level: 'silent' });
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-held-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function broker(online: { is: boolean }) {
  const sent: Array<Extract<WireEvent, { type: 'credential.request' }>> = [];
  const made = new CredentialBroker({
    hostId: 'h1',
    send: (e) => void sent.push(e as (typeof sent)[number]),
    isOnline: () => online.is,
    logger: silent,
  });
  return { broker: made, sent };
}

describe('CredentialBroker', () => {
  it('waits while the server is unreachable and asks when it is back', async () => {
    const online = { is: false };
    const { broker: b, sent } = broker(online);
    const got = b.get('providerKey', 'groq', { purpose: 'voice' });
    expect(sent).toEqual([]);
    online.is = true;
    b.connected();
    b.answer({ type: 'credential.response', requestId: sent[0]!.requestId, value: 'v' });
    expect(await got).toEqual({ value: 'v' });
  });

  it('a refusal is an error, and nothing answers it twice', async () => {
    const { broker: b, sent } = broker({ is: true });
    const got = b.get('claude', 'a', { purpose: 'turn' });
    b.answer({ type: 'credential.response', requestId: sent[0]!.requestId, error: 'no' });
    await expect(got).rejects.toThrow('no');
  });
});

describe('Claude accounts the server holds', () => {
  it('removes a stored token and asks for one as it is used', async () => {
    const storePath = join(home, 'claude-oauth.json');
    writePatchStore(
      {
        accounts: [{ id: 'a', label: 'Work', credential: { accessToken: 'stored-token-value' } }],
        activeAccountId: 'a',
      },
      { storePath },
    );
    const accounts = new ClaudeAccounts({
      logger: silent,
      lifecycle: { own: () => undefined },
      oauthOpts: { storePath },
      state: createAccountState({ patchHome: home, logger: silent }),
      sdkBackend: 'real',
      claudeCredentialsPath: undefined,
      credentialOk: true,
    });
    accounts.attach({
      hostId: 'h1',
      outbox: { pending: () => [] },
      settings: { accountStrategy: { claude: 'priority', codex: 'priority' } },
      emit: () => undefined,
    } as unknown as Parameters<ClaudeAccounts['attach']>[0]);
    const { broker: b, sent } = broker({ is: true });
    accounts.attachBroker(b);

    accounts.applyShared([{ id: 'a', label: 'Work', connected: true, apiKey: false }]);
    expect(readFileSync(storePath, 'utf8')).not.toContain('stored-token-value');

    const resolved = accounts.resolveOAuth('a');
    await vi.waitFor(() => expect(sent.some((r) => r.purpose === 'turn')).toBe(true));
    for (const r of sent)
      b.answer({ type: 'credential.response', requestId: r.requestId, value: 'fresh' });
    expect(await resolved).toEqual({ ok: true, accessToken: 'fresh' });
    expect(readFileSync(storePath, 'utf8')).not.toContain('fresh');
  });
});

describe('the account’s MCP servers on a host', () => {
  it('drops what an earlier version wrote to the shared pool’s state file', async () => {
    const stateFile = join(home, 'shared-mcp.json');
    writeFileSync(
      stateFile,
      JSON.stringify({
        port: 0,
        token: 't',
        servers: {
          a: {
            spec: { name: 'x', command: 'c', args: [], env: { K: 'stored-secret' } },
            cwd: null,
          },
        },
      }),
    );
    const pool = new SharedMcpPool({
      stateFile,
      socketPath: localSocketPath(home, 'mcp'),
      proxy: { command: 'unused', args: [] },
    });
    await pool.listen();
    expect(readFileSync(stateFile, 'utf8')).not.toContain('stored-secret');
    await pool.close();
  });
});

describe('the shared settings’ env on a host', () => {
  const settingsFile = () => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));

  it('is removed from settings.json where Patch wrote it, and left where a person did', () => {
    const shared = JSON.stringify({ env: { TOKEN: 'stored' }, model: 'm' });
    const managed = overlayClaudeSettings(home, shared, []);
    const after = overlayClaudeSettings(home, JSON.stringify({ model: 'm' }), managed);
    expect(settingsFile()).toEqual({ model: 'm' });

    writeFileSync(join(home, 'settings.json'), JSON.stringify({ env: { MINE: '1' } }));
    overlayClaudeSettings(home, JSON.stringify({ model: 'm' }), after);
    expect(settingsFile()).toEqual({ env: { MINE: '1' }, model: 'm' });
  });

  it('is asked for by a run that loads the user’s settings, and by no other', async () => {
    const ran: SdkRunOptions[] = [];
    const account = new ClaudeAccountEnv();
    const backend = withAccountEnv(
      {
        run: (opts) => {
          ran.push(opts);
          return (async function* () {})();
        },
        openChatSession: async () => {
          throw new Error('not used');
        },
      },
      account,
    );
    account.set('1', async () => JSON.stringify({ TOKEN: 'asked' }));
    for (const opts of [{}, { settingSources: [] }] as Partial<SdkRunOptions>[])
      for await (const _ of backend.run(opts as SdkRunOptions)) void _;
    expect(ran.map((o) => o.accountEnv)).toEqual([{ TOKEN: 'asked' }, undefined]);
  });
});
