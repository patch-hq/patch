// Paused, waiting for sign-in and out of credit come from the state of the
// account a chat's turn ran on (spec/12 § Limits and sign-in, spec/10 § Account
// states). The host says only that it holds a turn owed on a limit, with the
// provider's words and reset; the server reads the account.

import { describe, test, expect } from 'vitest';
import type { AccountState, HostChatFacts, TurnLimit, WireEvent } from '@patch/wire';
import {
  AT_REST,
  deriveStatus,
  emptyFacts,
  type ChatStatusFacts,
  type HostFacts,
} from '../src/chat-status.js';
import { stateRig, type StateRig } from './helpers/chat-state-rig.js';

const facts = (host: Partial<HostFacts>): ChatStatusFacts => ({
  ...emptyFacts(),
  host: { ...AT_REST, ...host },
});
const lookup =
  (states: Record<string, AccountState>) =>
  (id: string): AccountState | undefined =>
    states[id];

describe('deriveStatus with account states', () => {
  const limited = facts({
    owed: { scope: 'session', resetsAt: 500, accountId: 'a', message: 'limit reached' },
  });

  test('a limit the account confirms pauses until the account says it resets', async () => {
    expect(
      deriveStatus(limited, false, lookup({ a: { state: 'limited', until: 900 } })),
    ).toMatchObject({
      state: 'paused',
      reason: 'session',
      resetsAt: 900,
      message: 'limit reached',
      accountId: 'a',
    });
  });

  test('a signed-out account waits for sign-in, whatever the limit said', async () => {
    expect(deriveStatus(limited, false, lookup({ a: { state: 'signed_out' } }))).toMatchObject({
      state: 'waiting_for_sign_in',
      reason: 'signed_out',
      accountId: 'a',
    });
  });

  test('an account out of credit is a wait, never a failure', async () => {
    expect(
      deriveStatus(limited, false, lookup({ a: { state: 'out', message: 'no credit' } })),
    ).toMatchObject({ state: 'paused', accountId: 'a' });
  });

  test('a broken account fails with its message', async () => {
    expect(
      deriveStatus(limited, false, lookup({ a: { state: 'broken', message: 'bad org' } })),
    ).toMatchObject({ state: 'failed', reason: 'account_broken', message: 'bad org' });
  });

  test('credit back leaves the owed turn paused until it runs or the user continues it', async () => {
    expect(deriveStatus(limited, false, lookup({ a: { state: 'ready' } }))).toMatchObject({
      state: 'paused',
      resetsAt: 500,
    });
  });

  test('a limit no one states a reset for is a wait with no reset, never a failure', async () => {
    const noReset = facts({
      owed: { scope: 'unknown', accountId: 'a', message: 'Quota exceeded' },
    });
    const waiting = deriveStatus(noReset, false, lookup({ a: { state: 'limited' } }));
    expect(waiting).toMatchObject({ state: 'paused', message: 'Quota exceeded', accountId: 'a' });
    expect(waiting).not.toHaveProperty('resetsAt');
    // An account the server does not hold: the fact alone.
    expect(deriveStatus(noReset)).toMatchObject({ state: 'paused' });
    expect(deriveStatus(limited)).toMatchObject({ state: 'paused', resetsAt: 500 });
  });

  test('a limit the host no longer holds is not a pause', async () => {
    expect(deriveStatus(facts({ owed: null })).state).toBe('idle');
  });

  test('the account of the latest turn stands in when the limit names none', async () => {
    const f = facts({ accountId: 'a', owed: { scope: 'week', resetsAt: 5, message: '' } });
    expect(deriveStatus(f, false, lookup({ a: { state: 'signed_out' } }))).toMatchObject({
      state: 'waiting_for_sign_in',
      accountId: 'a',
    });
  });

  test('a failed turn on a limited account reads as the failure it was: a limit is only what the host owes', async () => {
    const failed = facts({
      accountId: 'acp1',
      failed: { code: 'sdk_error', message: 'Gemini CLI: 429 quota' },
    });
    expect(
      deriveStatus(failed, false, lookup({ acp1: { state: 'limited', until: 9_000 } })),
    ).toEqual({
      state: 'failed',
      reason: 'sdk_error',
      message: 'Gemini CLI: 429 quota',
    });
  });

  test('a failed turn on a signed-out or spent account stops and asks', async () => {
    const failed = facts({
      accountId: 'a',
      failed: { code: 'sdk_error', message: '401' },
    });
    expect(deriveStatus(failed, false, lookup({ a: { state: 'signed_out' } }))).toMatchObject({
      state: 'waiting_for_sign_in',
      accountId: 'a',
    });
    expect(
      deriveStatus(failed, false, lookup({ a: { state: 'out', message: 'top up' } })),
    ).toMatchObject({ state: 'failed', reason: 'out_of_credit', message: 'top up' });
    expect(deriveStatus(failed, false, lookup({ a: { state: 'ready' } }))).toMatchObject({
      state: 'failed',
      reason: 'sdk_error',
    });
  });

  test('a sign-in failure reads idle once its account is signed in again', async () => {
    const f = facts({
      accountId: 'a',
      failed: { code: 'claude_oauth_missing', message: 'm' },
    });
    expect(deriveStatus(f, false, lookup({ a: { state: 'signed_out' } })).state).toBe(
      'waiting_for_sign_in',
    );
    expect(deriveStatus(f, false, lookup({ a: { state: 'ready' } })).state).toBe('idle');
    // A host whose account the server cannot name keeps the code's word.
    expect(deriveStatus({ ...f, host: { ...f.host, accountId: null } }).state).toBe(
      'waiting_for_sign_in',
    );
  });
});

describe('ChatState: a turn owed on a limit', () => {
  const spawned: WireEvent = { type: 'chat.spawned', chatId: 'c1', hostId: 'h1', folder: '/w' };
  const hold: TurnLimit = { accountId: 'a', scope: 'session', resetsAt: 500, message: 'hit' };
  const snapshot = (over: Partial<HostChatFacts> = {}, complete = false): WireEvent => ({
    type: 'host.chat_facts',
    hostId: 'h1',
    chats: [{ chatId: 'c1', ...AT_REST, accountId: 'a', ...over }],
    ...(complete ? { complete } : {}),
  });

  const make = async () => {
    const states: Record<string, AccountState> = { a: { state: 'limited', until: 500 } };
    const reg = await stateRig({ now: () => 100 });
    reg.setAccounts({ state: (id) => states[id] });
    const seen: string[] = [];
    reg.onStatusChange((e) => seen.push(e.chatStatus!.state));
    await reg.observe(spawned);
    return { reg, states, seen };
  };

  test('paused with the reset, then running when the host runs the owed turn', async () => {
    const { reg } = await make();
    await reg.observe(snapshot({ owed: hold }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({
      state: 'paused',
      reason: 'session',
      resetsAt: 500,
      accountId: 'a',
    });
    await reg.observe(snapshot({ turns: [{ turnId: 't2', branchId: 'main' }] }));
    expect(reg.get('c1')?.chatStatus?.state).toBe('running');
  });

  test('the account moving under a paused chat moves the chat: sign-out, sign-in, credit back', async () => {
    const { reg, states, seen } = await make();
    await reg.observe(snapshot({ owed: hold }));
    states['a'] = { state: 'signed_out' };
    await reg.accountStatesChanged();
    expect(reg.get('c1')?.chatStatus).toMatchObject({
      state: 'waiting_for_sign_in',
      accountId: 'a',
    });
    states['a'] = { state: 'limited', until: 500 };
    await reg.accountStatesChanged();
    expect(reg.get('c1')?.chatStatus?.state).toBe('paused');
    states['a'] = { state: 'ready' };
    await reg.accountStatesChanged();
    // Credit back leaves the owed turn paused until it runs or the user continues it.
    expect(reg.get('c1')?.chatStatus?.state).toBe('paused');
    expect(seen).toEqual(['paused', 'waiting_for_sign_in', 'paused']);
  });

  test('out of credit is a wait: paused, never failed', async () => {
    const { reg, states } = await make();
    states['a'] = { state: 'out', message: 'Your credit balance is too low' };
    await reg.observe(snapshot({ owed: { ...hold, scope: 'unknown', message: 'credit' } }));
    expect(reg.get('c1')?.chatStatus?.state).toBe('paused');
  });

  test('a limit with no reset is a wait with the provider words, not a failure', async () => {
    const { reg, states } = await make();
    states['a'] = { state: 'limited' };
    await reg.observe(
      snapshot({ owed: { accountId: 'a', scope: 'unknown', message: 'Quota hit' } }),
    );
    expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'paused', message: 'Quota hit' });
  });

  test('a host that holds an owed turn is never read as idle, even with nothing said of the limit', async () => {
    const { reg, states } = await make();
    states['a'] = { state: 'ready' };
    await reg.observe(snapshot({ owed: { scope: 'unknown', message: '' } }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'paused', accountId: 'a' });
  });

  test('switch provider: the host stops holding the turn and the chat is at rest, however its account moves', async () => {
    const { reg } = await make();
    await reg.observe(snapshot({ owed: hold }));
    await reg.observe(snapshot());
    expect(reg.get('c1')?.chatStatus?.state).toBe('idle');
    await reg.accountStatesChanged();
    expect(reg.get('c1')?.chatStatus?.state).toBe('idle');
  });

  test('paused before a host restart stays paused through it, never idle or failed on the way', async () => {
    const { reg, seen } = await make();
    await reg.observe(snapshot({ owed: hold }));
    await reg.markAway('h1', 'restarting');
    await reg.markAway('h1', null);
    await reg.observe(snapshot({ owed: hold }, true));
    await reg.observe(snapshot({ owed: hold }, true));
    expect(reg.get('c1')?.chatStatus?.state).toBe('paused');
    expect(seen.filter((s) => s === 'idle' || s === 'failed')).toEqual([]);
  });
});
