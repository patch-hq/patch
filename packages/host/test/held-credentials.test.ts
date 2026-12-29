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
import { CredentialBroker, CredentialUnanswered } from '../src/credentialBroker.js';
import { createOneShots } from '../src/accounts/oneShots.js';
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

function broker(online: { is: boolean }, o: { timeoutMs?: number } = {}) {
  const sent: Array<Extract<WireEvent, { type: 'credential.request' }>> = [];
  const made = new CredentialBroker({
    hostId: 'h1',
    send: (e) => void sent.push(e as (typeof sent)[number]),
    isOnline: () => online.is,
    logger: silent,
    ...o,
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

describe('a server that does not answer', () => {
  afterEach(() => vi.useRealTimers());

  it('is its own failure, never a refusal', async () => {
    vi.useFakeTimers();
    const { broker: b } = broker({ is: true });
    const got = b.get('claude', 'a', { purpose: 'turn' });
    const seen = expect(got).rejects.toBeInstanceOf(CredentialUnanswered);
    await vi.advanceTimersByTimeAsync(30_001);
    await seen;
  });

  it('asks the server for a few at a time, so a crowd does not arrive together', async () => {
    const { broker: b, sent } = broker({ is: true });
    const asks = Array.from({ length: 50 }, (_, i) =>
      b.get('claude', `a${i}`, { purpose: 'turn' }),
    );
    const first = sent.length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(50);
    for (let n = 0; sent.length < 50 && n < 50; n++) {
      b.answer({ type: 'credential.response', requestId: sent[n]!.requestId, value: 'v' });
    }
    expect(sent).toHaveLength(50);
    for (const r of sent.slice(first))
      b.answer({ type: 'credential.response', requestId: r.requestId, value: 'v' });
    expect((await Promise.all(asks)).every((c) => c.value === 'v')).toBe(true);
  });

  it('a reconnect asks again for what was waiting, still a few at a time', async () => {
    const online = { is: false };
    const { broker: b, sent } = broker(online);
    for (let i = 0; i < 50; i++) void b.get('claude', `a${i}`, { purpose: 'turn' }).catch(() => {});
    online.is = true;
    b.connected();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThan(50);
    b.close();
  });
});

describe('a read that stands until something changes', () => {
  const late = (sent: Array<{ requestId: string }>, n: number) => ({
    type: 'credential.response' as const,
    requestId: sent[n]!.requestId,
    value: 'late',
  });

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function leftUnanswered() {
    const { broker: b, sent } = broker({ is: true });
    const got = b.untilAnswered(() => b.get('providerKey', 'deepinfra', { purpose: 'voice' }));
    await vi.advanceTimersByTimeAsync(30_001);
    expect(sent).toHaveLength(1);
    return { b, sent, got };
  }

  it('is made again when the server answers, even too late for the ask', async () => {
    const { b, sent, got } = await leftUnanswered();
    b.answer(late(sent, 0));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    b.answer({ type: 'credential.response', requestId: sent[1]!.requestId, value: 'v' });
    expect(await got).toEqual({ value: 'v' });
  });

  it('is made again on a reconnect', async () => {
    const { b, sent, got } = await leftUnanswered();
    b.connected();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    b.answer({ type: 'credential.response', requestId: sent[1]!.requestId, value: 'v' });
    expect(await got).toEqual({ value: 'v' });
  });

  it('ends on a refusal, and when the host shuts down', async () => {
    const refused = await leftUnanswered();
    refused.b.connected();
    await vi.waitFor(() => expect(refused.sent).toHaveLength(2));
    refused.b.answer({
      type: 'credential.response',
      requestId: refused.sent[1]!.requestId,
      error: 'no',
    });
    await expect(refused.got).rejects.toThrow('no');

    const closing = await leftUnanswered();
    closing.b.close();
    await expect(closing.got).rejects.toThrow('The host is shutting down');
  });
});

describe('Claude accounts the server holds', () => {
  function held() {
    const storePath = join(home, 'claude-oauth.json');
    const state = createAccountState({ patchHome: home, logger: silent });
    const accounts = new ClaudeAccounts({
      logger: silent,
      lifecycle: { own: () => undefined },
      oauthOpts: { storePath },
      state,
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
    const { broker: b, sent } = broker({ is: true }, { timeoutMs: 20 });
    accounts.attachBroker(b);
    accounts.applyShared([
      { id: 'a', label: 'Work', connected: true, apiKey: false },
      { id: 'b', label: 'Home', connected: true, apiKey: false },
    ]);
    state.directory.register('claude', {
      held: () => accounts.held(),
      strategy: () => 'priority',
    });
    return { accounts, b, sent, state };
  }

  it('says the server has not answered apart from the server refusing', async () => {
    const { accounts, b, sent } = held();
    const silent_ = await accounts.resolveOAuth('a');
    expect(silent_).toMatchObject({ ok: false, unanswered: true });
    const refused = accounts.resolveOAuth('a');
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(1));
    b.answer({ type: 'credential.response', requestId: sent.at(-1)!.requestId, error: 'no' });
    expect(await refused).toEqual({ ok: false, reason: 'Work: no' });
  });

  it('a background call stays on its account and ends, rather than moving to the next', async () => {
    const { accounts, state, sent } = held();
    const warn = vi.fn();
    const shots = createOneShots({
      claude: accounts,
      state,
      backgroundAccount: () => 'auto',
      logger: { ...silent, warn } as unknown as typeof silent,
    });
    const run = vi.fn(async () => 'done');
    await expect(shots.runOnAccountWithCredit('title', run)).rejects.toBeInstanceOf(
      CredentialUnanswered,
    );
    expect(run).not.toHaveBeenCalled();
    expect(new Set(sent.map((r) => r.id))).toEqual(new Set(['a']));
    expect(
      warn.mock.calls.filter(([, text]) => String(text).includes('no account to run on')),
    ).toEqual([]);
  });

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
      secret: Buffer.from('the secret of this host'),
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
