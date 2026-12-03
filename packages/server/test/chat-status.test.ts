// A chat's status, decided by the server alone (spec/12 § Chat status): the
// host states what it holds for a chat whole, the server replaces its copy and
// derives one status from it, what only the server knows and the accounts.

import { describe, test, expect } from 'vitest';
import pino from 'pino';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatStateEvent, HostChatFacts, WireEvent } from '@patch/wire';
import {
  AT_REST,
  deriveStatus,
  emptyFacts,
  factsOnHeldResolved,
  factsOnHostSnapshot,
  isAllowedTransition,
  turnPhase,
  nextStatus,
  restoredFacts,
  type ChatStatusFacts,
  type HostFacts,
} from '../src/chat-status.js';
import { ChatRegistry } from '../src/chat-registry.js';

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
    ['a held message', facts({}, { held: ['L1'] }), 'queued_offline'],
    [
      'a planned restart mid-turn',
      facts({ turns: [turn] }, { away: 'restarting' }),
      'host_restarting',
    ],
    ['a silent host mid-turn', facts({ turns: [turn] }, { away: 'offline' }), 'host_offline'],
    ['a cut-off turn', facts({ interrupted: true }), 'interrupted'],
    [
      'a turn owed on a limit',
      facts({ owed: { scope: 'session', resetsAt: 5, message: 'm' } }),
      'paused',
    ],
    ['a turn about to start', facts({ pending: 1 }), 'running'],
    [
      'a retry scheduled',
      facts({ retrying: true, failed: { code: 'x', message: 'y' } }),
      'running',
    ],
    [
      'a signed-out account',
      facts({ failed: { code: 'claude_oauth_missing', message: 'm' } }),
      'waiting_for_sign_in',
    ],
    ['a failed turn', facts({ failed: { code: 'sdk_error', message: 'boom' } }), 'failed'],
  ] as const)('%s → %s', (_name, f, expected) => {
    expect(deriveStatus(f).state).toBe(expected);
  });

  test('work the server owes keeps a chat running between turns', () => {
    expect(deriveStatus(facts(), true).state).toBe('running');
  });

  test('a pause carries its reset time and account; a failure its reason and words', () => {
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

  test('a silent host outranks everything it was doing: never a stale running', () => {
    expect(
      deriveStatus(facts({ turns: [turn], requests: [ask(true)] }, { away: 'offline' })).state,
    ).toBe('host_offline');
  });
});

describe('a host snapshot replaces the host facts whole', () => {
  test('nothing of the last one is added to', () => {
    const running = factsOnHostSnapshot(emptyFacts(), {
      ...AT_REST,
      turns: [turn],
      requests: [ask(true)],
    });
    const later = factsOnHostSnapshot(running, { ...AT_REST, interrupted: true });
    expect(later.host).toEqual({ ...AT_REST, interrupted: true });
  });

  test('a turn running takes what the server held for the chat; the host speaking ends its away mark', () => {
    const prev = facts({}, { held: ['L1'], heldExpired: 'x', away: 'offline', awaySince: 3 });
    const next = factsOnHostSnapshot(prev, { ...AT_REST, turns: [turn] });
    expect(next).toMatchObject({ held: [], heldExpired: null, away: null, awaySince: null });
  });

  test('a snapshot without a turn leaves a held message held', () => {
    const next = factsOnHostSnapshot(facts({}, { held: ['L1'] }), AT_REST);
    expect(next.held).toEqual(['L1']);
  });

  test('only the server’s own facts are read back from disk', () => {
    const saved = facts({ turns: [turn] }, { held: ['L1'], away: 'offline', awaySince: 4 });
    expect(restoredFacts(JSON.parse(JSON.stringify(saved)) as ChatStatusFacts)).toEqual({
      ...saved,
      host: AT_REST,
    });
  });

  test('a message the host took is no longer held', () => {
    expect(factsOnHeldResolved(facts({}, { held: ['L1', 'L2'] }), 'L1').held).toEqual(['L2']);
  });
});

describe('transitions', () => {
  // spec/12 § Allowed transitions, row by row.
  test.each([
    ['idle', 'running'],
    ['interrupted', 'running'],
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
    ['host_restarting', 'interrupted'],
    ['host_offline', 'interrupted'],
    ['host_offline', 'idle'],
    ['host_offline', 'failed'],
    ['host_offline', 'paused'],
    ['idle', 'queued_offline'],
    ['interrupted', 'queued_offline'],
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
    ['interrupted', 'host_offline'],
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
    ['paused', 'interrupted'],
  ] as const)('%s → %s is not', (from, to) => {
    expect(isAllowedTransition(from, to)).toBe(false);
  });

  test('a status may always stay put, and `since` moves only when the state changes', () => {
    expect(isAllowedTransition('failed', 'failed')).toBe(true);
    const a = nextStatus(null, { state: 'running' }, 10);
    const b = nextStatus(a, { state: 'running' }, 20);
    const c = nextStatus(b, { state: 'idle' }, 30);
    expect([a.since, b.since, c.since]).toEqual([10, 10, 30]);
  });
});

describe('turnPhase', () => {
  test('reads a status the way the notifiers and the job gate need it', () => {
    const phase = (f: ReturnType<typeof facts>, owed = false) =>
      turnPhase({ ...deriveStatus(f, owed), since: 0 });
    expect(phase(facts({ turns: [turn] }))).toBe('running');
    expect(phase(facts({ turns: [turn], requests: [ask(false)] }))).toBe('permission');
    // A chat parked on the agent's own question takes a message as an idle one did.
    expect(phase(facts({ declaredQuestion: true }))).toBe('idle');
    expect(phase(facts({ requests: [ask(true)] }))).toBe('idle');
    expect(phase(facts({ failed: { code: 'x', message: 'y' } }))).toBe('failed');
    expect(phase(facts({}, { away: 'offline' }))).toBe('away');
    expect(phase(facts({}, { away: 'restarting' }))).toBe('away');
    expect(phase(facts({ owed: { scope: 'session', resetsAt: 5, message: '' } }))).toBe('idle');
    expect(turnPhase(undefined)).toBeUndefined();
  });

  test('a question is told from a permission by the reason on the waiting status', () => {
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

describe('ChatRegistry status', () => {
  const spawned = (chatId = 'c1', hostId = 'h1'): WireEvent => ({
    type: 'chat.spawned',
    chatId,
    hostId,
    folder: '/w',
  });
  const make = () => {
    let now = 100;
    const warnings: unknown[] = [];
    const logger = { warn: (o: unknown) => warnings.push(o) } as unknown as pino.Logger;
    const reg = new ChatRegistry({ now: () => now, logger });
    const told: ChatStateEvent[] = [];
    reg.onStatusChange((e) => told.push(e));
    return { reg, warnings, told, tick: (to: number) => (now = to) };
  };
  const status = (reg: ChatRegistry, chatId = 'c1') => reg.get(chatId)?.chatStatus?.state;

  test('derives the status from the host’s snapshot and keeps it on the row', () => {
    const { reg, tick, told } = make();
    reg.observe(spawned());
    expect(reg.get('c1')?.chatStatus).toEqual({ state: 'idle', since: 100 });
    tick(200);
    reg.observe(snapshot({ turns: [turn] }));
    expect(reg.get('c1')?.chatStatus).toEqual({ state: 'running', since: 200 });
    tick(300);
    reg.observe(snapshot());
    expect(reg.get('c1')?.chatStatus).toEqual({ state: 'idle', since: 300 });
    expect(told.map((e) => e.chatStatus?.state)).toEqual(['running', 'idle']);
  });

  test('a snapshot sent again changes nothing; one that is stale is replaced by the next', () => {
    const { reg, told } = make();
    reg.observe(spawned());
    reg.observe(snapshot({ turns: [turn] }));
    reg.observe(snapshot({ turns: [turn] }));
    expect(told).toHaveLength(1);
    reg.observe(snapshot());
    expect(status(reg)).toBe('idle');
  });

  test("a host's chat.state never changes the status, whatever it says", () => {
    const { reg } = make();
    reg.observe(spawned());
    reg.observe(state({ activity: 'running', chatStatus: { state: 'failed', since: 1 } }));
    expect(status(reg)).toBe('idle');
  });

  test('a question open then answered moves the chat to waiting and back', () => {
    const { reg } = make();
    reg.observe(spawned());
    reg.observe(snapshot({ turns: [turn], requests: [ask(true)] }));
    expect(status(reg)).toBe('waiting_for_user');
    reg.observe(snapshot({ turns: [turn] }));
    expect(status(reg)).toBe('running');
  });

  test('a failed turn reads failed with its reason, and running again drops it', () => {
    const { reg } = make();
    reg.observe(spawned());
    reg.observe(snapshot({ failed: { code: 'sdk_error', message: 'boom' } }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({
      state: 'failed',
      reason: 'sdk_error',
      message: 'boom',
    });
    reg.observe(snapshot({ turns: [turn] }));
    expect(reg.get('c1')?.chatStatus?.state).toBe('running');
  });

  test('a limit pauses with its reset; the account the turn ran on can change that', () => {
    const { reg } = make();
    reg.observe(spawned());
    reg.observe(snapshot({ owed: { scope: 'session', resetsAt: 9, message: 'm' } }));
    expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'paused', resetsAt: 9 });
  });

  test('a snapshot that names a chat the server does not know is ignored', () => {
    const { reg } = make();
    reg.observe(snapshot({ turns: [turn] }, { chatId: 'nobody' }));
    expect(reg.get('nobody')).toBeUndefined();
  });

  test('a complete snapshot puts every chat of that host it leaves out at rest, and no other host’s', () => {
    const { reg } = make();
    reg.observe(spawned('c1', 'h1'));
    reg.observe(spawned('c2', 'h1'));
    reg.observe(spawned('c3', 'h2'));
    for (const chatId of ['c1', 'c2', 'c3']) reg.observe(snapshot({ turns: [turn] }, { chatId }));
    reg.observe(everyChat('h1', { chatId: 'c1', turns: [turn] }));
    expect([status(reg, 'c1'), status(reg, 'c2'), status(reg, 'c3')]).toEqual([
      'running',
      'idle',
      'running',
    ]);
  });

  test('a held message queues an idle chat but not a running one, and a turn takes it', () => {
    const { reg } = make();
    reg.observe(spawned());
    expect(reg.markQueued('c1', 'L1')?.chatStatus?.state).toBe('queued_offline');
    expect(reg.markQueued('c1', 'L1')).toBeNull();
    reg.observe(snapshot({ turns: [turn] }));
    expect(status(reg)).toBe('running');
    expect(reg.factsOf('c1')?.held).toEqual([]);
    expect(reg.markQueued('c1', 'L1')).toBeNull();
  });

  test('a held message that expires fails the chat with why, as the server alone can', () => {
    const { reg, warnings } = make();
    reg.observe(spawned());
    reg.markQueued('c1', 'L1');
    const ev = reg.markHeldExpired('c1', 'Not delivered');
    expect(ev?.chatStatus).toMatchObject({
      state: 'failed',
      reason: 'held_message_expired',
      message: 'Not delivered',
    });
    expect(warnings).toEqual([]);
  });

  test('one of two held messages expiring fails the chat with why', () => {
    const { reg } = make();
    reg.observe(spawned());
    reg.markQueued('c1', 'L1');
    reg.markQueued('c1', 'L2');
    expect(reg.markHeldExpired('c1', 'Not delivered', 'L1')?.chatStatus?.state).toBe('failed');
    expect(reg.factsOf('c1')?.held).toEqual(['L2']);
  });

  test('a host removed from the account drops what was held for it', () => {
    const { reg } = make();
    reg.observe(spawned());
    reg.markQueued('c1', 'L1');
    expect(reg.dropHeldForHost('h1').map((e) => e.chatStatus?.state)).toEqual(['idle']);
  });

  test('a change no allowed transition covers is applied and logged as a fault', () => {
    const { reg, warnings } = make();
    reg.observe(spawned());
    reg.observe(snapshot({ failed: { code: 'sdk_error', message: 'x' } }));
    expect(status(reg)).toBe('failed');
    expect(warnings).toContainEqual(expect.objectContaining({ from: 'idle', to: 'failed' }));
  });

  test('work the server owes keeps the chat running and is worked out again when it goes', () => {
    const { reg, told } = make();
    let owed = true;
    reg.setOwedWork(() => owed);
    reg.observe(spawned());
    reg.observe(snapshot({ turns: [turn] }));
    reg.observe(snapshot());
    expect(status(reg)).toBe('running');
    owed = false;
    reg.recompute('c1');
    expect(status(reg)).toBe('idle');
    expect(told.at(-1)?.chatStatus?.state).toBe('idle');
  });

  // spec/12 § Chat status: every chat of an away host reads it, whatever it was
  // doing; the host's own snapshot decides again when it is back.
  describe('a host going and coming back', () => {
    test('every chat of the host: restarting, offline after the window, as the snapshot says when back', () => {
      const { reg } = make();
      reg.observe(spawned());
      reg.observe(spawned('c2', 'h2'));
      reg.observe(snapshot({ turns: [turn] }));
      reg.markHostAway('h1', 'restarting');
      expect(status(reg)).toBe('host_restarting');
      expect(status(reg, 'c2')).toBe('idle');
      reg.markHostAway('h1', 'offline');
      expect(status(reg)).toBe('host_offline');
      reg.observe(everyChat('h1', { turns: [turn] }));
      expect(status(reg)).toBe('running');
    });

    test('a running chat whose turn ended while the host was away: idle, with nothing held over', () => {
      const { reg } = make();
      reg.observe(spawned());
      reg.observe(snapshot({ turns: [turn] }));
      reg.markHostAway('h1', 'offline');
      reg.observe(everyChat('h1'));
      expect(status(reg)).toBe('idle');
    });

    test('a turn cut off by the host going: interrupted once the host says so', () => {
      const { reg } = make();
      reg.observe(spawned());
      reg.observe(snapshot({ turns: [turn] }));
      reg.markHostAway('h1', 'restarting');
      reg.observe(everyChat('h1', { interrupted: true }));
      expect(status(reg)).toBe('interrupted');
    });

    test('a message held for the away host wins over host offline, and the host taking it ends that', () => {
      const { reg } = make();
      reg.observe(spawned());
      reg.markHostAway('h1', 'offline');
      reg.markQueued('c1', 'L1');
      expect(reg.get('c1')?.chatStatus).toMatchObject({ state: 'queued_offline', away: 'offline' });
      reg.observe({ type: 'chat.input_ack', chatId: 'c1', localId: 'L1' });
      expect(status(reg)).toBe('host_offline');
    });

    test('the away mark survives a server restart, and the host’s snapshot clears it', () => {
      const dir = mkdtempSync(join(tmpdir(), 'chat-status-away-'));
      try {
        const path = join(dir, 'chat-index.jsonl');
        const first = new ChatRegistry({ persistPath: path, logger: pino({ level: 'silent' }) });
        first.observe(spawned());
        first.observe(snapshot({ turns: [turn] }));
        first.markHostAway('h1', 'offline');
        first.flush();
        const second = new ChatRegistry({ persistPath: path, logger: pino({ level: 'silent' }) });
        expect(status(second)).toBe('host_offline');
        second.observe(everyChat('h1'));
        expect(status(second)).toBe('idle');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('a held message the host takes', () => {
    test('a message the host refuses (chat.error naming it): not queued any more', () => {
      const { reg } = make();
      reg.observe(spawned());
      reg.markQueued('c1', 'L1');
      reg.observe({
        type: 'chat.error',
        chatId: 'c1',
        rejectedLocalId: 'L1',
        error: { code: 'sdk_error', message: 'no' },
      } as WireEvent);
      expect(status(reg)).toBe('idle');
    });

    test("the server queue's own ack to one surface is not the host taking the message", () => {
      const { reg } = make();
      reg.observe(spawned());
      reg.markQueued('c1', 'L1');
      reg.observe({ type: 'chat.input_ack', chatId: 'c1', localId: 'L1', forSurfaceId: 's' });
      expect(status(reg)).toBe('queued_offline');
    });
  });
});
