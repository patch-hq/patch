// spec/10 § Choosing an account, § Limits — a turn never starts on an account
// already known to have no credit. There is nothing to learn from it: the
// provider refuses it, a model process is started for nothing, and on the host
// that reported it (2026-11-23) chats that had just failed on a signed-out
// Bedrock profile were moved straight onto subscriptions already sidelined as
// limited, each failing again before parking. When nothing usable is left the
// turn pauses as a limit with the earliest reset, without asking any model.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  AccountChooser,
  AccountDirectory,
  waitText,
  type HeldAccount,
} from '../src/accounts/accountChoice.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import { acpProvider } from '../src/acpProvider.js';
import { codexProvider } from '../src/codexProvider.js';
import { Daemon } from '../src/chatRunner.js';
import { type OAuthCheckResult } from '../src/hostOptions.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { lastOwed } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = Date.UTC(2026, 10, 23, 15);
const HOUR = 3_600_000;

function host(accounts: HeldAccount[]) {
  const directory = new AccountDirectory();
  for (const provider of ['claude', 'codex', 'acp']) {
    directory.register(provider, { held: () => accounts, strategy: () => 'priority' });
  }
  const ledger = new AccountLedger({ poolOf: (id) => directory.poolOf(id) });
  const state = { directory, ledger, chooser: new AccountChooser(directory, ledger) };
  return { ...state, state };
}
const held = (id: string, connected = true): HeldAccount => ({ id, label: id, connected });
const refusal = (until?: number) =>
  ({ kind: 'limit', source: 'refusal', reason: 'limit', ...(until ? { until } : {}) }) as const;

describe('routing never hands out a known-limited account', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('with every account spent there is nowhere to run, and the turn is told the earliest reset', () => {
    const { chooser, ledger } = host([held('a'), held('b')]);
    ledger.mark('a', refusal(NOW + 5 * HOUR));
    ledger.mark('b', refusal(NOW + 2 * HOUR));
    expect(chooser.choose({ scope: 'claude', starting: true })).toMatchObject({
      waitingOn: { accountId: 'b', resetsAt: NOW + 2 * HOUR },
    });
  });

  it('a signed-out account and spent subscriptions: nothing runs, and the subscriptions are what it waits on', () => {
    const { chooser, ledger } = host([held('bed', false), held('a'), held('b')]);
    ledger.mark('a', refusal(NOW + 5 * HOUR));
    ledger.mark('b', refusal(NOW + 13 * HOUR));
    expect(chooser.choose({ scope: 'claude' })).toMatchObject({ waitingOn: { accountId: 'a' } });
    expect(chooser.choose({ scope: 'claude', pin: 'bed' })).toMatchObject({
      refused: { kind: 'signed_out' },
    });
  });

  it('failover skips a spent account and lands on the one with credit', () => {
    const { chooser, ledger } = host([held('a'), held('b'), held('c')]);
    ledger.mark('a', refusal(NOW + HOUR));
    ledger.mark('b', refusal(NOW + HOUR));
    expect(chooser.choose({ scope: 'claude', starting: true })).toMatchObject({
      account: { id: 'c' },
    });
  });

  it('an account a usage reading says is at its limit is skipped before any turn is refused on it', () => {
    const { chooser, ledger } = host([held('a'), held('b')]);
    ledger.mark('a', {
      kind: 'limit',
      source: 'reading',
      reason: 'reading',
      until: NOW + 3 * HOUR,
    });
    expect(chooser.choose({ scope: 'claude', starting: true })).toMatchObject({
      account: { id: 'b' },
    });
    expect(chooser.choose({ scope: 'claude', pin: 'a' })).toMatchObject({
      waitingOn: { accountId: 'a', resetsAt: NOW + 3 * HOUR, pinned: true },
    });
  });

  it('unknown usage is not a limit: an account with no reading is still used', () => {
    expect(host([held('unread')]).chooser.choose({ scope: 'claude' })).toMatchObject({
      account: { id: 'unread' },
    });
  });

  it('says which account it waits on and when it returns', () => {
    const w = { accountId: 'w', label: 'Work', pinned: false };
    expect(waitText({ ...w, kind: 'limit', resetsAt: Date.UTC(2026, 10, 23, 17, 30) })).toBe(
      'No account this chat may use has credit. Work is limited until 2026-11-23T17:30:00Z.',
    );
    expect(waitText({ ...w, kind: 'out' })).toContain('Work is out of credit');
    expect(waitText({ ...w, kind: 'limit', pinned: true })).toBe(
      'Pinned to Work, which is limited and states no reset.',
    );
  });
});

describe('no provider starts a turn on a spent account', () => {
  const credentialFor = async (provider: 'codex' | 'acp') => {
    const { state, ledger } = host([held('only')]);
    ledger.mark('only', refusal(NOW + HOUR));
    if (provider === 'codex') {
      const adapter = codexProvider({
        codexAccounts: { ensureConnected: async () => undefined } as never,
        codexBackend: {} as never,
        state,
      });
      return adapter.resolveCredential('openai/gpt-5', { chatId: 'c' });
    }
    const adapter = acpProvider({
      acpBackend: {} as never,
      acpRegistry: {
        agent: () => ({ id: 'fake', label: 'Fake', apiKeyEnv: 'KEY' }),
        command: () => 'fake',
      } as never,
      acpAccounts: { forAgent: () => [{ id: 'only' }] } as never,
      state,
    });
    return adapter.resolveCredential('acp/fake/m', { chatId: 'c' });
  };

  it.each(['codex', 'acp'] as const)(
    '%s: the one account is spent, so the turn waits on it',
    async (provider) => {
      vi.setSystemTime(NOW);
      expect(await credentialFor(provider)).toMatchObject({
        ok: false,
        limit: { accountId: 'only', resetsAt: NOW + HOUR },
      });
    },
  );
});

describe('a turn with nowhere to run does not start', () => {
  function setup(credential: OAuthCheckResult) {
    const home = mkdtempSync(join(tmpdir(), 'patch-spent-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-spent-folder-')));
    const events: WireEvent[] = [];
    const calls = { n: 0 };
    const backend: SdkBackend = withSessions({
      run: (): AsyncGenerator<SdkEnvelope> => {
        calls.n += 1;
        async function* gen(): AsyncGenerator<SdkEnvelope> {
          yield { type: 'result', sessionId: 's', content: 'done', raw: {} };
        }
        return gen();
      },
    });
    const asked: Array<string | undefined> = [];
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(backend),
      accountService: fakeAccountService({
        resolveCredential: async () => credential,
        nextAfterExhausted: (_chatId, spent) => {
          asked.push(spent);
          return undefined;
        },
        hostOutOfCredit: () => true,
      }),

      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => NOW,
      generateChatId: () => `chat-${++id}`,
    });
    return { daemon, events, folder, calls, asked };
  }

  it('every account spent: parked as a limit until the earliest reset, and no model is asked', async () => {
    const resetsAt = NOW + 2 * HOUR;
    const { daemon, events, folder, calls, asked } = setup({
      ok: false,
      reason: waitText({ accountId: 'b', label: 'B', kind: 'limit', resetsAt, pinned: false }),
      limit: { accountId: 'b', resetsAt },
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(calls.n).toBe(0);
    // The limit is blamed on the account it waits on.
    expect(asked).toEqual(['b']);
    expect(daemon.chatState.get(chatId)?.activity).not.toBe('running');
    const block = lastOwed(events, chatId);
    expect(block?.accountId).toBe('b');
    expect(block?.resetsAt).toBe(resetsAt);
  });

  it('out of credit with no reset: stopped, no timer, and no model is asked', async () => {
    const { daemon, events, folder, calls } = setup({
      ok: false,
      reason: waitText({ accountId: 'a', label: 'A', kind: 'out', pinned: false }),
      limit: { accountId: 'a', kind: 'out' },
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(calls.n).toBe(0);
    expect(daemon.chatState.get(chatId)?.activity).not.toBe('running');
    expect(lastOwed(events, chatId)?.resumeAt).toBeUndefined();
  });
});
