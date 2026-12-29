// ACP accounts (spec/10 § Account states, § Choosing an account, § Limits;
// decisions 24 and 25): an ACP agent with more than one account follows the
// shared account order and strategy, a chat can be locked to one account, and a
// turn the agent refuses with a limit runs again on the next account the chat
// may use. What the agent said about each account (a limit, a sign-in or key
// refusal, a turn completed) is reported to the server as this host's
// `host.account` for the ACP backend, and survives a host restart.

import { lastOwed } from './serverView.js';
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { HostAccountEvent, HeldCredentials, WireEvent } from '@patch/wire';
import { AcpBackend, AcpLimitError, AcpSignedOutError } from '../src/acpBackend.js';
import { createAccountState } from '../src/accounts/accountState.js';
import { createAccountService } from '../src/accounts/accountService.js';
import { recordRefusal } from '../src/accounts/refusal.js';
import { AcpAccounts } from '../src/acpAccounts.js';
import { ACP_REFUSAL_HOLD_MS, acpProvider } from '../src/acpProvider.js';
import type { ProviderAdapters } from '../src/providerAdapters.js';
import { AcpRegistry } from '../src/acpRegistry.js';
import { Daemon } from '../src/chatRunner.js';
import { type DurableTurnConfig } from '../src/durableTurn.js';
import { withAvailability } from '../src/testingAccountService.js';
import { createMetaStore } from '../src/meta.js';
import { harnessTraitsForModel } from '../src/harnesses.js';
import { fakeAgent } from './fixtures/acpFake.js';

const SPENT = 'spent-key-0000000000000000';
const GOOD = 'good-key-00000000000000000';
const BAD = 'bad-key-000000000000000000';
type HeldAcpAccount = NonNullable<HeldCredentials['acp']>[number];

/** What the server would answer for each account a test has listed. */
const served = new Map<string, string>();
const account = (id: string, apiKey: string, agentId = 'fake'): HeldAcpAccount => {
  served.set(id, apiKey);
  return { id, agentId, label: id, rev: apiKey };
};
const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The accounts, ledger and chooser as the host wires them, with ACP registered. */
function accountsOnHost(root = mkdtempSync(join(tmpdir(), 'acp-accounts-'))) {
  const state = createAccountState({ patchHome: root, logger: pino({ level: 'silent' }) });
  const changes: string[][] = [];
  const accounts: AcpAccounts = new AcpAccounts(state.ledger, () => changes.push([]));
  state.directory.register('acp', {
    held: (scope) => accounts.held(scope),
    strategy: () => 'priority',
  });
  return { accounts, state, changes };
}

describe('AcpAccounts', () => {
  it('lists an agent’s accounts for the chooser, and an account with auto off only to a chat pinned to it', () => {
    const { accounts, state } = accountsOnHost();
    accounts.apply([
      { ...account('a1', 'k1'), auto: false },
      account('a2', 'k2'),
      account('b1', 'k3', 'other'),
    ]);
    expect(accounts.held('acp:fake').map((a) => a.id)).toEqual(['a1', 'a2']);
    const on = (pin?: string) => {
      const choice = state.chooser.choose({ scope: 'acp:fake', pin });
      return 'account' in choice ? choice.account.id : choice;
    };
    expect(on()).toBe('a2');
    expect(on('a1')).toBe('a1');
    expect(on('gone')).toBe('a2');
  });

  it('never runs a turn on a refused account: a pinned chat waits, an Automatic one moves on, and a new key is a new chance', () => {
    const { accounts, state } = accountsOnHost();
    accounts.apply([account('a1', 'k1'), account('a2', 'k2')]);
    recordRefusal(state.ledger, 'a1', 'quota', undefined, ACP_REFUSAL_HOLD_MS);
    accounts.markSignedOut('a2', 'key refused');
    expect(state.chooser.choose({ scope: 'acp:fake' })).toMatchObject({
      waitingOn: { accountId: expect.any(String), pinned: false },
    });
    expect(state.chooser.choose({ scope: 'acp:fake', pin: 'a1' })).toMatchObject({
      waitingOn: { accountId: 'a1', pinned: true },
    });
    accounts.apply([account('a1', 'k1'), account('a2', 'k2-new')]);
    expect(state.ledger.get('a2')).toBeUndefined();
    expect(state.chooser.choose({ scope: 'acp:fake' })).toMatchObject({ account: { id: 'a2' } });
  });

  it('reports what the agent said about each account as facts for the server', () => {
    const { accounts, state } = accountsOnHost();
    accounts.apply([account('a1', 'k1'), account('a2', 'k2'), account('a3', 'k3')]);
    recordRefusal(
      state.ledger,
      'a1',
      'Fake ACP: 429 quota exceeded',
      undefined,
      ACP_REFUSAL_HOLD_MS,
    );
    accounts.markSignedOut('a2', 'Fake ACP refused its API key');
    accounts.noteWorked('a3');
    const report = accounts.report('h1', 'acp');
    expect(report).toMatchObject({ type: 'host.account', hostId: 'h1', backendId: 'acp' });
    expect(report.accounts?.[0]).toMatchObject({
      id: 'a1',
      refusal: {
        kind: 'limit',
        message: 'Fake ACP: 429 quota exceeded',
        until: expect.any(Number),
      },
    });
    expect(report.accounts?.[1]).toMatchObject({
      needsSignIn: true,
      error: 'Fake ACP refused its API key',
    });
    expect(report.accounts?.[2]).toMatchObject({ usage: { at: expect.any(Number) } });
    // A turn completed on a refused account: credit, reported as a reading taken then.
    accounts.noteWorked('a1');
    expect(accounts.report('h1', 'acp').accounts?.[0]).toMatchObject({
      usage: { at: expect.any(Number) },
    });
    expect(accounts.report('h1', 'acp').accounts?.[0]?.refusal).toBeUndefined();
  });

  it('keeps its refusals across a restart, through the ledger file', () => {
    const root = mkdtempSync(join(tmpdir(), 'acp-restart-'));
    const first = accountsOnHost(root);
    first.accounts.apply([account('a1', 'k1'), account('a2', 'k2')]);
    first.accounts.markSignedOut('a1', 'key refused');
    const second = accountsOnHost(root);
    second.accounts.apply([account('a1', 'k1'), account('a2', 'k2')]);
    expect(second.state.ledger.get('a1')).toMatchObject({ kind: 'out' });
  });

  it('a limit refused before any tool ran is safe to run again on another account', () => {
    const traits = harnessTraitsForModel('acp/fake/x');
    expect(traits.turnRetrySafe(new AcpLimitError('quota', true))).toBe(true);
    expect(traits.turnRetrySafe(new AcpLimitError('quota', false))).toBe(false);
  });
});

/** A chat on the fake agent, through the chat core and the real ACP adapter, wired as the host wires it. */
function setup(accountList: HeldAcpAccount[], opts: { preferred?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'acp-failover-'));
  const cwd = join(root, 'cwd');
  const agentState = join(root, 'agent-state');
  mkdirSync(cwd);
  mkdirSync(agentState);
  const agentLog = join(root, 'agent.log');
  const reports: HostAccountEvent[] = [];
  const state = createAccountState({
    patchHome: join(root, 'patch-home'),
    logger: pino({ level: 'silent' }),
  });
  const accounts: AcpAccounts = new AcpAccounts(state.ledger, () =>
    reports.push(accounts.report('d1', 'acp')),
  );
  state.directory.register('acp', {
    held: (scope) => accounts.held(scope),
    strategy: () => 'priority',
  });
  accounts.apply(accountList);
  const registry = new AcpRegistry({
    providerKey: async () => undefined,
    accountKey: async (_agentId, accountId) =>
      accounts.get(accountId ?? '') ? served.get(accountId!) : undefined,
    baseEnv: () => ({
      ...process.env,
      FAKE_ACP_STATE: agentState,
      FAKE_ACP_LOG: agentLog,
      FAKE_ACP_LIMIT_KEY: SPENT,
      FAKE_ACP_REJECT_KEY: BAD,
    }),
    scratchDir: join(root, 'scratch'),
    clientVersion: '1.0.0',
  });
  registry.setConfigured([fakeAgent({ apiKeyEnv: 'FAKE_ACP_KEY' })]);
  const backend = new AcpBackend(registry, '1.0.0', {
    signedOut: (id, reason) => accounts.markSignedOut(id, reason),
    worked: (id) => accounts.noteWorked(id),
  });
  const config: DurableTurnConfig = {
    turnsDir: join(root, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  const known = new Set<string>();
  const events: WireEvent[] = [];
  const ranOn: Array<string | undefined> = [];
  const acpAdapters = {
    acp: acpProvider({
      acpBackend: backend,
      acpRegistry: registry,
      acpAccounts: accounts,
      state,
    }),
  } as unknown as ProviderAdapters;
  const acpService = createAccountService({
    adapters: acpAdapters,
    state,
    claude: { limitInfo: () => undefined } as never,
    codex: { limitInfo: () => undefined },
    logger: pino({ level: 'silent' }),
  });
  const daemon: Daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(join(root, 'patch-home')),
    durableTurns: config,
    sdkBackend: {
      run: () => {
        throw new Error('an ACP chat runs on its session');
      },
      openChatSession: async (o) => {
        ranOn.push(o.accountId);
        const session = await backend.openChatSession(o);
        known.add(session.sessionId!);
        return session;
      },
    },
    sessionProbe: { hasSession: (o: { sessionId: string }) => known.has(o.sessionId) },
    sessionStoreRoot: join(root, 'projects'),
    ...withAvailability(acpService, { state, adapters: acpAdapters }),

    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
  });
  daemon.folderTrust.trust(cwd); // an ACP agent starts only in a trusted folder
  const spawn = async (): Promise<string> => {
    const chatId = await daemon.spawner.spawn({
      folder: cwd,
      model: 'acp/fake/fake-pro',
      permissionMode: 'bypassPermissions',
    } as any);
    if (opts.preferred !== undefined) daemon.settings.setPreferredAccount(chatId, opts.preferred);
    return chatId;
  };
  const replies = (chatId: string) =>
    events.flatMap((e) =>
      e.type === 'chat.message' && e.chatId === chatId && e.role === 'assistant' ? [e.content] : [],
    );
  const errors = (chatId: string) =>
    events.flatMap((e) =>
      e.type === 'chat.error' && e.chatId === chatId ? [e.error.message] : [],
    );
  const prompts = () =>
    readFileSync(agentLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((r) => r.method === 'session/prompt').length;
  const settle = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 400 && !done(); i++) await sleep(25);
  };
  const end = async (): Promise<void> => {
    daemon.shutdown();
    await daemon.sessionTurns.closeAll('shutdown');
  };
  return {
    daemon,
    events,
    accounts,
    state,
    reports,
    ranOn,
    spawn,
    replies,
    errors,
    prompts,
    settle,
    end,
  };
}

describe('a chat on an ACP agent with two accounts', () => {
  it('continues on the second account when the first hits a limit, and reports the limit', async () => {
    const t = setup([account('first', SPENT), account('second', GOOD)]);
    const chatId = await t.spawn();
    await t.daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l1' });
    // The re-run is started by the failover, not awaited by the first send.
    await t.settle(() => t.replies(chatId).length > 0);
    expect(t.ranOn).toEqual(['first', 'second']);
    expect(t.replies(chatId)).toEqual(['heard:']);
    expect(t.prompts()).toBe(2);
    expect(t.state.ledger.get('first') !== undefined).toBe(true);
    // The server is told: the first refused with a limit, the second worked.
    const last = t.reports.at(-1)!;
    expect(last.accounts?.find((a) => a.id === 'first')?.refusal).toMatchObject({ kind: 'limit' });
    expect(last.accounts?.find((a) => a.id === 'second')?.usage?.at).toBeTypeOf('number');
    // The next turn starts straight on the second account.
    await t.daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l2' });
    expect(t.ranOn.at(-1)).toBe('second');
    await t.end();
  }, 60_000);

  it('a chat locked to an account runs on it, and waits on it when it is refused', async () => {
    const t = setup([account('first', GOOD), account('second', SPENT)], {
      preferred: 'second',
    });
    const chatId = await t.spawn();
    await t.daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l1' });
    await t.settle(() => t.errors(chatId).length > 0);
    // Locked, and the user did not choose another account: no move to `first`.
    expect(t.ranOn).toEqual(['second']);
    expect(t.replies(chatId)).toEqual([]);
    // The refused turn is owed as a limit, which the one limit path reports. The agent states no reset, so
    // the time shown is when the account is next tried: the hold the provider adapter puts on it.
    const owed = lastOwed(t.events, chatId);
    expect(owed).toMatchObject({ accountId: 'second' });
    expect(Math.abs(owed!.resetsAt! - (Date.now() + ACP_REFUSAL_HOLD_MS))).toBeLessThan(60_000);
    await t.end();
  }, 60_000);

  it('a key the provider rejects is signed out: skipped, and reported as needing a sign-in', async () => {
    const t = setup([account('bad', BAD), account('good', GOOD)]);
    const chatId = await t.spawn();
    await t.daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l1' });
    await t.settle(() => t.reports.some((r) => r.accounts?.some((a) => a.needsSignIn)));
    expect(t.ranOn).toEqual(['bad']);
    expect(t.state.ledger.get('bad') !== undefined).toBe(true);
    const bad = t.reports.at(-1)!.accounts?.find((a) => a.id === 'bad');
    expect(bad).toMatchObject({ needsSignIn: true });
    expect(bad?.error).toMatch(/refused its API key: API key not valid/);
    // The next turn skips it.
    await t.daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l2' });
    await t.settle(() => t.replies(chatId).length > 0);
    expect(t.ranOn.at(-1)).toBe('good');
    expect(t.replies(chatId).at(-1)).toMatch(/^heard:/);
    await t.end();
  }, 60_000);

  it('names the key refusal as a sign-in error of its own', () => {
    expect(new AcpSignedOutError('Fake ACP', 'API key not valid').message).toBe(
      'Fake ACP refused its API key: API key not valid. Replace the key under Settings → Providers.',
    );
  });
});
