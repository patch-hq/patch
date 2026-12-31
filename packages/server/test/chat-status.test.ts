// A chat's status, decided by the server alone (spec/12 § Chat status): the
// host states what it holds for a chat whole, the server replaces its copy and
// derives one status from it, what only the server knows and the accounts.

import { describe, test, expect } from 'vitest';
import pino from 'pino';
import type {
  AccountState,
  ChatStateEvent,
  HostChatFacts,
  TurnLimit,
  WireEvent,
} from '@patch/wire';
import {
  AT_REST,
  deriveStatus,
  emptyFacts,
  factsOnHostSnapshot,
  isFinished,
  isAllowedTransition,
  turnPhase,
  nextStatus,
  restoredFacts,
  type ChatStatusFacts,
  type HostFacts,
} from '../src/chat-status.js';
import { isAtRest } from '../src/chat-facts.js';
import { stateRig, type StateRig } from './helpers/chat-state-rig.js';
import type { AwayHost } from '../src/chat-status.js';

const state = (over: Partial<ChatStateEvent> = {}): ChatStateEvent =>
  ({
    type: 'chat.state',
    chatId: 'c1',
    permissionMode: 'auto',
    lastUpdated: 1,
    ...over,
  }) as ChatStateEvent;

const facts = (
  host: Partial<HostFacts> = {},
  over: Partial<ChatStatusFacts> = {},
): ChatStatusFacts => ({
  ...emptyFacts(),
  host: { ...AT_REST, ...host },
  ...over,
});

const turn = { turnId: 't', branchId: 'main' };
const away = (kind: AwayHost['kind']): AwayHost => ({ kind, since: 3, hostName: 'Mac' });
const ask = (question: boolean) => ({ id: 'r', question });

/** What a host sends: its facts for the chats named, and with `complete` every chat it holds. */
const snapshot = (
  over: Partial<HostChatFacts> = {},
  opts: { hostId?: string; complete?: boolean; chatId?: string } = {},
): WireEvent => ({
  type: 'host.chat_facts',
  hostId: opts.hostId ?? 'h1',
  chats: [{ chatId: opts.chatId ?? 'c1', ...AT_REST, ...over }],
  ...(opts.complete ? { complete: true } : {}),
});
const everyChat = (hostId = 'h1', ...chats: Partial<HostChatFacts>[]): WireEvent => ({
  type: 'host.chat_facts',
  hostId,
  chats: chats.map((c) => ({ chatId: 'c1', ...AT_REST, ...c })),
  complete: true,
});

describe('deriveStatus: every status from its facts', () => {
  test.each([
    ['nothing at all', facts(), 'idle'],
    ['a turn running', facts({ turns: [turn] }), 'running'],
    [
      'an approval while its turn runs',
      facts({ turns: [turn], requests: [ask(false)] }),
      'waiting_for_user',
    ],
    ['a question after its turn ended', facts({ requests: [ask(true)] }), 'waiting_for_user'],
    ['a declared question', facts({ declaredQuestion: true }), 'waiting_for_user'],
    ['a planned restart mid-turn', facts({ turns: [turn] }), 'host_restarting', away('restarting')],
    ['a silent host mid-turn', facts({ turns: [turn] }), 'host_offline', away('offline')],
    [
      'a turn owed on a limit',
      facts({ owed: { scope: 'session', resetsAt: 5, message: 'm' } }),
      'paused',
    ],
    ['a turn about to start', facts({ pending: 1 }), 'running'],
    [
      'a signed-out account',
      facts({ failed: { code: 'claude_oauth_missing', message: 'm' } }),
      'waiting_for_sign_in',
    ],
    ['a failed turn', facts({ failed: { code: 'sdk_error', message: 'boom' } }), 'failed'],
  ] as const)('%s → %s', (_name, f, expected, awayHost = null) => {
    expect(deriveStatus(f, false, undefined, awayHost).state).toBe(expected);
  });

  test('an away host says how, since when and whose it is, on every state it reads', async () => {
    const fields = { away: 'offline', awaySince: 3, hostName: 'Mac' };
    expect(deriveStatus(facts(), false, undefined, away('offline'))).toEqual({
      state: 'host_offline',
      ...fields,
    });
    expect(deriveStatus(facts(), true, undefined, away('offline'))).toEqual({
      state: 'queued_offline',
      ...fields,
    });
  });

  test('a turn waiting for its provider to be reachable is paused for the connection', async () => {
    expect(deriveStatus(facts({ waitingForConnection: true }))).toEqual({
      state: 'paused',
      reason: 'no_connection',
    });
  });

  test('a turn waiting to be tried again is paused for the retry, with the reason in words', async () => {
    const status = deriveStatus(
      facts({ retrying: { cause: 'broken', attempt: 1, of: 3, retryAt: Date.now() + 2000 } }),
    );
    expect(status).toMatchObject({ state: 'paused', reason: 'retrying' });
    expect(status.message).toMatch(/^Error, trying again \(attempt 2 of 3\)/);
    expect(deriveStatus(facts({ retrying: { cause: 'outage', attempt: 1 } })).message).toBe(
      'Provider erroring',
    );
    const unreachable = deriveStatus(
      facts({ retrying: { cause: 'outage', unreachable: true, provider: 'Claude', attempt: 1 } }),
    );
    expect(unreachable.message).toBe("Can't reach Claude");
    const silent = deriveStatus(
      facts({
        retrying: {
          cause: 'outage',
          unreachable: true,
          provider: 'the Patch server',
          attempt: 1,
          retryAt: Date.UTC(2027, 0, 1, 10, 40),
        },
      }),
    );
    expect(silent).toMatchObject({ state: 'paused', reason: 'retrying' });
    expect(silent.message).toMatch(/^Can't reach the Patch server · trying again /);
  });

  test('work the server owes keeps a chat running between turns', async () => {
    expect(deriveStatus(facts(), true).state).toBe('running');
  });

  test('a pause carries its reset time and account; a failure its reason and words', async () => {
    expect(
      deriveStatus(
        facts({ owed: { scope: 'session', resetsAt: 5, accountId: 'a', message: 'm' } }),
      ),
    ).toMatchObject({
      state: 'paused',
      reason: 'session',
      resetsAt: 5,
      accountId: 'a',
      message: 'm',
    });
    expect(
      deriveStatus(facts({ failed: { code: 'claude_session_missing', message: 'gone' } })),
    ).toEqual({ state: 'failed', reason: 'session_gone', message: 'gone' });
    expect(deriveStatus(facts({}, { heldExpired: 'not delivered' }))).toEqual({
      state: 'failed',
      reason: 'held_message_expired',
      message: 'not delivered',
    });
  });

  test('a silent host outranks everything it was doing: never a stale running', async () => {
    expect(
      deriveStatus(
        facts({ turns: [turn], requests: [ask(true)] }),
        false,
        undefined,
        away('offline'),
      ).state,
    ).toBe('host_offline');
  });
});

describe('a host snapshot replaces the host facts whole', () => {
  test('nothing of the last one is added to', async () => {
    const running = factsOnHostSnapshot(
      emptyFacts(),
      {
        ...AT_REST,
        turns: [turn],
        requests: [ask(true)],
      },
      true,
    );
    const later = factsOnHostSnapshot(running, { ...AT_REST, pending: 2 }, true);
    expect(later.host).toEqual({ ...AT_REST, pending: 2 });
  });

  test('a turn running clears an expired message', async () => {
    const prev = facts({}, { heldExpired: 'x' });
    const next = factsOnHostSnapshot(prev, { ...AT_REST, turns: [turn] }, true);
    expect(next.heldExpired).toBeNull();
  });

  test('a snapshot without a turn leaves an expired message as it was', async () => {
    const next = factsOnHostSnapshot(facts({}, { heldExpired: 'x' }), AT_REST, false);
    expect(next.heldExpired).toBe('x');
  });

  test('only the server’s own facts are read back from disk', async () => {
    const saved = facts({ turns: [turn] }, { heldExpired: 'x' });
    expect(restoredFacts(JSON.parse(JSON.stringify(saved)) as ChatStatusFacts)).toEqual({
      ...saved,
      host: AT_REST,
    });
  });
});

describe('transitions', () => {
  // spec/12 § Allowed transitions, row by row.
  test.each([
    ['idle', 'running'],
    ['paused', 'running'],
    ['waiting_for_sign_in', 'running'],
    ['failed', 'running'],
    ['running', 'waiting_for_user'],
    ['waiting_for_user', 'running'],
    ['running', 'idle'],
    ['waiting_for_user', 'idle'],
    ['running', 'paused'],
    ['running', 'waiting_for_sign_in'],
    ['running', 'failed'],
    ['running', 'host_restarting'],
    ['waiting_for_user', 'host_restarting'],
    ['running', 'host_offline'],
    ['waiting_for_user', 'host_offline'],
    ['host_restarting', 'host_offline'],
    ['host_restarting', 'running'],
    ['host_offline', 'running'],
    ['host_offline', 'waiting_for_user'],
    ['host_offline', 'idle'],
    ['host_offline', 'failed'],
    ['host_offline', 'paused'],
    ['idle', 'queued_offline'],
    ['failed', 'queued_offline'],
    ['queued_offline', 'running'],
    ['paused', 'idle'],
    ['waiting_for_sign_in', 'idle'],
    ['paused', 'failed'],
    ['paused', 'waiting_for_sign_in'],
    ['waiting_for_sign_in', 'paused'],
    ['failed', 'paused'],
    ['failed', 'waiting_for_sign_in'],
    // A host going takes every chat of it, whatever it was doing.
    ['idle', 'host_offline'],
    ['idle', 'host_restarting'],
    ['paused', 'host_restarting'],
    ['waiting_for_sign_in', 'host_offline'],
    ['failed', 'host_offline'],
    ['queued_offline', 'host_offline'],
    // A message held while it is away, and the host's own facts when it is back.
    ['host_offline', 'queued_offline'],
    ['host_restarting', 'queued_offline'],
    ['host_restarting', 'idle'],
    ['host_offline', 'waiting_for_sign_in'],
  ] as const)('%s → %s is allowed', (from, to) => {
    expect(isAllowedTransition(from, to)).toBe(true);
  });

  test.each([
    ['idle', 'failed'],
    ['failed', 'idle'],
    ['host_offline', 'host_restarting'],
  ] as const)('%s → %s is not', (from, to) => {
    expect(isAllowedTransition(from, to)).toBe(false);
  });

  test('a status may always stay put, and `since` moves only when the state changes', async () => {
    expect(isAllowedTransition('failed', 'failed')).toBe(true);
    const a = nextStatus(null, { state: 'running' }, 10);
    const b = nextStatus(a, { state: 'running' }, 20);
    const c = nextStatus(b, { state: 'idle' }, 30);
    expect([a.since, b.since, c.since]).toEqual([10, 10, 30]);
  });
});

describe('turnPhase', () => {
  test('reads a status the way the notifiers and the job gate need it', async () => {
    const phase = (f: ReturnType<typeof facts>, owed = false) =>
      turnPhase({ ...deriveStatus(f, owed), since: 0 });
    expect(phase(facts({ turns: [turn] }))).toBe('running');
    expect(phase(facts({ turns: [turn], requests: [ask(false)] }))).toBe('permission');
    // A chat parked on the agent's own question takes a message as an idle one did.
    expect(phase(facts({ declaredQuestion: true }))).toBe('idle');
    expect(phase(facts({ requests: [ask(true)] }))).toBe('idle');
    expect(phase(facts({ failed: { code: 'x', message: 'y' } }))).toBe('failed');
    expect(turnPhase({ state: 'host_offline', since: 0 })).toBe('away');
    expect(turnPhase({ state: 'host_restarting', since: 0 })).toBe('away');
    expect(phase(facts({ owed: { scope: 'session', resetsAt: 5, message: '' } }))).toBe('idle');
    expect(turnPhase(undefined)).toBeUndefined();
  });

  test('a question is told from a permission by the reason on the waiting status', async () => {
    expect(deriveStatus(facts({ turns: [turn], requests: [ask(true)] }))).toMatchObject({
      state: 'waiting_for_user',
      reason: 'permission',
    });
    expect(deriveStatus(facts({ requests: [ask(true)] }))).toMatchObject({
      state: 'waiting_for_user',
      reason: 'question',
    });
  });
});

describe('ChatState status', () => {
  const spawned = (chatId = 'c1', hostId = 'h1'): WireEvent => ({
    type: 'chat.spawned',
    chatId,
    hostId,
    folder: '/w',
  });
  const make = async () => {
    let now = 100;
    const warnings: unknown[] = [];
    const logger = { warn: (o: unknown) => warnings.push(o) } as unknown as pino.Logger;
    const reg = await stateRig({ now: () => now, logger });
    const told: ChatStateEvent[] = [];
    reg.onStatusChange((e) => told.push(e));
    return { reg, warnings, told, tick: (to: number) => (now = to) };
  };
  const status = (reg: StateRig, chatId = 'c1') => reg.get(chatId)?.chatStatus?.state;

  test('derives the status from the host’s snapshot and keeps it on the row', async () => {
    const { reg, tick, told } = await make();
    await reg.observe(spawned());
    expect(reg.get('c1')?.chatStatus).toEqual({ state: 'idle', since: 100 });
    tick(200);
    await reg.observe(snapshot({ turns: [turn] }));
    expect(reg.get('c1')?.chatStatus).toEqual({ state: 'running', since: 200, turnId: 't' });
    tick(300);
    await reg.observe(snapshot());
    expect(reg.get('c1')?.chatStatus).toEqual({ state: 'idle', since: 300 });
    expect(told.map((e) => e.chatStatus?.state)).toEqual(['running', 'idle']);
  });

  test('a snapshot sent again changes nothing; one that is stale is replaced by the next', async () => {
    const { reg, told } = await make();
    await reg.observe(spawned());
    await reg.observe(snapshot({ turns: [turn] }));
    await reg.observe(snapshot({ turns: [turn] }));
    expect(told).toHaveLength(1);
    await reg.observe(snapshot());
    expect(status(reg)).toBe('idle');
  });

  test("a host's chat.state never changes the status, whatever it says", async () => {
    const { reg } = await make();
    await reg.observe(spawned());
    await reg.observe(state({ activity: 'running', chatStatus: { state: 'failed', since: 1 } }));
    expect(status(reg)).toBe('idle');
  });

  test('a question open then answered moves the chat to waiting and back', async () => {
    const { reg } = await make();
    await reg.observe(spawned());
    await reg.observe(snapshot({ turns: [turn], requests: [ask(true)] }));
    expect(status(reg)).toBe('waiting_for_user');
    await reg.observe(snapshot({ turns: [turn] }));
    expect(status(reg)).toBe('running');
  });

  test('a failed turn reads failed with its reason, and running again drops it', async () => {
    const { reg } = await make();
    await reg.observe(spawned());
    await reg.observe(snapshot({ failed: { code: 'sdk_error', message: 'boom' } }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({
      state: 'failed',
      reason: 'sdk_error',
      message: 'boom',
    });
    await reg.observe(snapshot({ turns: [turn] }));
    expect(reg.get('c1')?.chatStatus?.state).toBe('running');
  });

  test('a limit pauses with its reset; the account the turn ran on can change that', async () => {
    const { reg } = await make();
    await reg.observe(spawned());
    await reg.observe(snapshot({ owed: { scope: 'session', resetsAt: 9, message: 'm' } }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'paused', resetsAt: 9 });
  });

  test('a snapshot that names a chat the server does not know is ignored', async () => {
    const { reg } = await make();
    await reg.observe(snapshot({ turns: [turn] }, { chatId: 'nobody' }));
    expect(reg.get('nobody')).toBeUndefined();
  });

  test('a complete snapshot puts every chat of that host it leaves out at rest, and no other host’s', async () => {
    const { reg } = await make();
    await reg.observe(spawned('c1', 'h1'));
    await reg.observe(spawned('c2', 'h1'));
    await reg.observe(spawned('c3', 'h2'));
    for (const chatId of ['c1', 'c2', 'c3'])
      await reg.observe(snapshot({ turns: [turn] }, { chatId }));
    await reg.observe(everyChat('h1', { chatId: 'c1', turns: [turn] }));
    expect([status(reg, 'c1'), status(reg, 'c2'), status(reg, 'c3')]).toEqual([
      'running',
      'idle',
      'running',
    ]);
  });

  test('a message the server holds for an away host queues the chat, until the host takes it', async () => {
    const { reg } = await make();
    let owed = true;
    reg.setOwedWork(() => owed);
    await reg.observe(spawned());
    await reg.markAway('h1', 'offline');
    expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'queued_offline', away: 'offline' });
    owed = false;
    await reg.recompute('c1');
    expect(status(reg)).toBe('host_offline');
  });

  test('a held message that expires fails the chat with why, as the server alone can', async () => {
    const { reg, warnings } = await make();
    await reg.observe(spawned());
    const ev = await reg.markHeldExpired('c1', 'Not delivered');
    expect(ev?.chatStatus).toMatchObject({
      state: 'failed',
      reason: 'held_message_expired',
      message: 'Not delivered',
    });
    expect(warnings).toEqual([]);
  });

  test('a change no allowed transition covers is applied and logged as a fault', async () => {
    const { reg, warnings } = await make();
    await reg.observe(spawned());
    await reg.observe(snapshot({ failed: { code: 'sdk_error', message: 'x' } }));
    expect(status(reg)).toBe('failed');
    expect(warnings).toContainEqual(expect.objectContaining({ from: 'idle', to: 'failed' }));
  });

  test('work the server owes keeps the chat running and is worked out again when it goes', async () => {
    const { reg, told } = await make();
    let owed = true;
    reg.setOwedWork(() => owed);
    await reg.observe(spawned());
    await reg.observe(snapshot({ turns: [turn] }));
    await reg.observe(snapshot());
    expect(status(reg)).toBe('running');
    owed = false;
    await reg.recompute('c1');
    expect(status(reg)).toBe('idle');
    expect(told.at(-1)?.chatStatus?.state).toBe('idle');
  });

  // spec/12 § Chat status: every chat of an away host reads it, whatever it was
  // doing; the host's own snapshot decides again when it is back.
  describe('a host going and coming back', () => {
    test('every chat of the host: restarting, offline after the window, as the snapshot says when back', async () => {
      const { reg } = await make();
      await reg.observe(spawned());
      await reg.observe(spawned('c2', 'h2'));
      await reg.observe(snapshot({ turns: [turn] }));
      await reg.markAway('h1', 'restarting');
      expect(status(reg)).toBe('host_restarting');
      expect(status(reg, 'c2')).toBe('idle');
      await reg.markAway('h1', 'offline');
      expect(status(reg)).toBe('host_offline');
      await reg.markAway('h1', null);
      await reg.observe(everyChat('h1', { turns: [turn] }));
      expect(status(reg)).toBe('running');
    });

    test('a running chat whose turn ended while the host was away: idle, with nothing held over', async () => {
      const { reg } = await make();
      await reg.observe(spawned());
      await reg.observe(snapshot({ turns: [turn] }));
      await reg.markAway('h1', 'offline');
      await reg.markAway('h1', null);
      await reg.observe(everyChat('h1'));
      expect(status(reg)).toBe('idle');
    });
  });
});

describe('deriveStatus: what the turn is parked on and how the last one ended', () => {
  const req = (kind: 'permission' | 'question' | 'handoff', message?: 'answers' | 'cancels') => ({
    id: kind,
    question: kind === 'question',
    kind,
    ...(message ? { message } : {}),
  });

  test.each([
    ['an approval', [req('permission')], { waitingOn: 'permission' }],
    [
      'a question',
      [req('question', 'answers')],
      { waitingOn: 'question', messageEffect: 'answers' },
    ],
    ['a hand-off', [req('handoff', 'cancels')], { waitingOn: 'handoff', messageEffect: 'cancels' }],
    [
      'an approval beside a hand-off: the approval, which a message does not settle',
      [req('handoff', 'cancels'), req('permission')],
      { waitingOn: 'permission' },
    ],
    [
      'a host that states no kind: read by the question flag',
      [{ id: 'q', question: true }],
      { waitingOn: 'question', messageEffect: 'answers' },
    ],
    [
      'a host that states no kind and no question',
      [{ id: 'p', question: false }],
      { waitingOn: 'permission' },
    ],
  ])('%s', (_name, requests, expected) => {
    const status = deriveStatus(facts({ turns: [turn], requests }));
    expect(status).toMatchObject({ state: 'waiting_for_user', ...expected });
    if (!('messageEffect' in expected)) expect(status).not.toHaveProperty('messageEffect');
  });

  test('a hand-off states its short label as the message; an approval or question states none', async () => {
    const labelled = { ...req('handoff', 'cancels'), label: 'Sign in to Cloudflare' };
    expect(deriveStatus(facts({ turns: [turn], requests: [labelled] }))).toMatchObject({
      waitingOn: 'handoff',
      message: 'Sign in to Cloudflare',
    });
    expect(
      deriveStatus(facts({ turns: [turn], requests: [req('handoff', 'cancels')] })),
    ).not.toHaveProperty('message');
    const q = { ...req('question', 'answers'), label: 'ignored' };
    expect(deriveStatus(facts({ turns: [turn], requests: [q] }))).not.toHaveProperty('message');
  });

  test('a declared question after the turn ended is a question a message answers', async () => {
    expect(deriveStatus(facts({ declaredQuestion: true }))).toMatchObject({
      waitingOn: 'question',
      messageEffect: 'answers',
    });
  });

  test('nothing is waited on while running, idle or failed', async () => {
    expect(deriveStatus(facts({ turns: [turn] }))).not.toHaveProperty('waitingOn');
    expect(deriveStatus(facts())).not.toHaveProperty('waitingOn');
  });

  test('the last turn end rides on whatever the status is, until the next turn ends', async () => {
    const lastEnd = { turnId: 't1', cause: 'interrupted' as const };
    expect(deriveStatus(facts({ lastEnd }))).toMatchObject({ state: 'idle', lastEnd });
    expect(deriveStatus(facts({ lastEnd, turns: [turn] }))).toMatchObject({
      state: 'running',
      lastEnd,
    });
    expect(deriveStatus(facts({ lastEnd: null }))).not.toHaveProperty('lastEnd');
    expect(deriveStatus(facts())).not.toHaveProperty('lastEnd');
  });

  test('a changed end is a changed status, so surfaces are told', async () => {
    const a = nextStatus(
      null,
      deriveStatus(facts({ lastEnd: { turnId: 't1', cause: 'stopped' } })),
      5,
    );
    const b = nextStatus(
      a,
      deriveStatus(facts({ lastEnd: { turnId: 't2', cause: 'completed' } })),
      9,
    );
    expect(b.since).toBe(5);
    expect(b.lastEnd).toEqual({ turnId: 't2', cause: 'completed' });
  });
});

describe('isFinished', () => {
  const finished = (state: string): boolean => isFinished({ state });

  test('a chat that is idle or failed has finished; every other status still owes its work', () => {
    expect(['idle', 'failed'].filter(finished)).toEqual(['idle', 'failed']);
    for (const s of [
      'running',
      'queued_offline',
      'waiting_for_user',
      'paused',
      'waiting_for_sign_in',
      'host_restarting',
      'host_offline',
    ]) {
      expect(finished(s), s).toBe(false);
    }
  });

  test('no status is unknown, not finished', () => {
    expect(isFinished(undefined)).toBe(false);
  });
});

describe('isAtRest', () => {
  test('a host stating nothing is going on is at rest, in whatever order and with whatever empty fields it says it', () => {
    const {
      turns,
      requests,
      pending,
      owed,
      retrying,
      declaredQuestion,
      toolSince,
      failed,
      accountId,
    } = AT_REST;
    const stated = {
      accountId,
      failed,
      lastEnd: null,
      pending,
      turns,
      requests,
      owed,
      retrying,
      declaredQuestion,
      toolSince,
    };
    expect(isAtRest({ host: stated, heldExpired: null, lost: null })).toBe(true);
    expect(isAtRest({ host: { ...stated, pending: 1 }, heldExpired: null, lost: null })).toBe(
      false,
    );
    expect(
      isAtRest({
        host: { ...stated, lastEnd: { turnId: 't', cause: 'completed' } },
        heldExpired: null,
        lost: null,
      }),
    ).toBe(false);
  });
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
