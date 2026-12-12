// The turn's context object and how a turn runs on it (spec/02 § Turn control):
// what the turn carries on its emits, what the slot holds while it runs, and the
// order it gives the chat back in.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatBranchesEvent, NativeRef, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { TurnControl } from '../src/turnControl.js';
import type { ChatEvents } from '../src/chat/events.js';
import { SESSION_TURN_POLICY, TurnRun } from '../src/chat/turnRun.js';
import { forkAt } from './forkPointFromLog.js';
import { readBack } from './helpers/readBack.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function setup(opts: { turnDelayMs?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-turnrun-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-turnrun-folder-'));
  const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-turnrun-projects-'));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend({
      claudeProjectsRoot: projectsRoot,
      ...(opts.turnDelayMs !== undefined ? { turnDelayMs: opts.turnDelayMs } : {}),
    }),
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder };
}

describe('TurnControl holds the turn it was given', () => {
  it('returns it while the turn runs and nothing once it has settled or been abandoned', () => {
    const tc = new TurnControl<{ name: string }>();
    const main = { name: 'main' };
    const side = { name: 'side' };
    tc.begin('c1', new AbortController(), undefined, main);
    tc.begin('c1', new AbortController(), 'b1', side);
    expect(tc.runOf('c1')).toBe(main);
    expect(tc.runOf('c1', 'b1')).toBe(side);

    tc.settle('c1', 'completed');
    expect(tc.runOf('c1')).toBeUndefined();
    expect(tc.runOf('c1', 'b1')).toBe(side);

    tc.abandon('c1', 'b1');
    expect(tc.runOf('c1', 'b1')).toBeUndefined();
  });
});

describe('TurnRun', () => {
  const req = { chatId: 'c1', message: 'hi', onBranch: 'c1-b0' };
  const stub = { emit: vi.fn(), nextSeq: vi.fn(() => 7), record: vi.fn() } as unknown as ChatEvents;

  it('takes the session policy unless the request names another', () => {
    expect(new TurnRun(req, stub).policy).toEqual(SESSION_TURN_POLICY);
    const policy = { broadcast: false, parks: false, durable: false, settlesChat: false };
    expect(new TurnRun({ ...req, policy }, stub).policy).toEqual(policy);
  });

  it('reads its track from the request', () => {
    expect(new TurnRun(req, stub).track).toBeUndefined();
    expect(new TurnRun({ ...req, track: { branchId: 'b1' } }, stub).track).toBe('b1');
  });

  it('puts its branch and the harness message being handled on every emit', () => {
    const emit = vi.fn();
    const nextSeq = vi.fn(() => 7);
    const run = new TurnRun(req, { emit, nextSeq } as unknown as ChatEvents);
    run.branchId = 'b9';
    const ref: NativeRef = { harness: 'claude', sessionId: 's', id: 'm' };

    expect(run.events.nextSeq()).toBe(7);
    expect(nextSeq).toHaveBeenCalledWith('c1', { branchId: 'b9' });

    run.ref = ref;
    const ev = { type: 'chat.message', chatId: 'c1' } as WireEvent;
    run.events.emit(ev);
    expect(emit).toHaveBeenCalledWith(ev, { ctx: { branchId: 'b9', ref } });

    run.ref = undefined;
    run.events.emit(ev);
    expect(emit).toHaveBeenLastCalledWith(ev, { ctx: { branchId: 'b9' } });
  });
});

describe('ChatEvents knows nothing of turns', () => {
  it('stamps an event with the branch it is given, and with the chat’s own track when given none', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const events_ = daemon['events'];
    const message = (seq: number) =>
      ({
        type: 'chat.message',
        chatId,
        role: 'system',
        content: 'x',
        seq,
        createdAt: 1,
      }) as WireEvent;

    events_.emit(message(events_.nextSeq(chatId, { branchId: 'elsewhere' })), {
      ctx: { branchId: 'elsewhere' },
    });
    events_.emit(message(events_.nextSeq(chatId)));

    const sent = events.filter((e) => e.type === 'chat.message') as Array<{ branchId?: string }>;
    expect(sent.at(-2)?.branchId).toBe('elsewhere');
    expect(sent.at(-1)?.branchId).toBe(events_.branchIdFor(chatId));
    daemon.shutdown();
  });
});

describe('a turn on a Daemon', () => {
  it('holds the chat from the first statement and gives it back when it settles', async () => {
    const { daemon, folder } = setup({ turnDelayMs: 150 });
    const chatId = await daemon.spawner.spawn({ folder });
    const control = daemon['turnControl'];

    const sent = daemon.pump.sendInput({ chatId, message: 'work', localId: 'l1' });
    await tick(40);
    expect(control.isRunning(chatId)).toBe(true);
    expect(control.runOf(chatId)?.chatId).toBe(chatId);
    expect(control.runOf(chatId)?.branchId).toBe(daemon['events'].branchIdFor(chatId));

    await sent;
    await daemon['runs'].get(chatId);
    expect(control.isRunning(chatId)).toBe(false);
    expect(control.runOf(chatId)).toBeUndefined();
    daemon.shutdown();
  });

  it('gives the chat back in order: settle, history, owed record, line, partial reply, delegates', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const order: string[] = [];
    const seen = <T extends object>(target: T, name: keyof T & string, label: string) => {
      const original = (target[name] as (...a: unknown[]) => unknown).bind(target);
      vi.spyOn(target, name as never).mockImplementation(((...a: unknown[]) => {
        order.push(label);
        return original(...a);
      }) as never);
    };
    seen(daemon as never, 'forgetRun', 'forget');
    seen(daemon['turnControl'], 'settle', 'settle');
    seen(daemon as never, 'closeTurnInHistory', 'history');
    seen(daemon.pump, 'persistPendingTurn', 'owed');
    seen(daemon.parks, 'admit', 'line');
    seen(daemon as never, 'finalisePartialReply', 'partial');
    seen(daemon.delegates, 'onTurnSettled', 'delegates');
    const settled = () => order.slice(order.indexOf('forget'));

    await daemon.pump.sendInput({ chatId, message: 'work', localId: 'l1' });
    await daemon['runs'].get(chatId);
    await tick();

    expect(settled().filter((l, i, all) => all.indexOf(l) === i)).toEqual([
      'forget',
      'settle',
      'history',
      'line',
      'partial',
      'delegates',
      'owed',
    ]);
    daemon.shutdown();
  });

  it('writes the first turn of a fork to the fork’s own track', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const first = readBack(daemon, chatId).find(
      (e) => e.type === 'chat.message' && e.role === 'user',
    ) as { seq: number };

    events.length = 0;
    await forkAt(daemon, { chatId, seq: first.seq, message: 'first, rephrased', localId: 'l2' });
    await daemon['runs'].get(chatId);

    const branches = events
      .filter((e): e is ChatBranchesEvent => e.type === 'chat.branches')
      .at(-1);
    const forkTrack = branches?.activeBranchId;
    expect(forkTrack).toBeDefined();
    expect(forkTrack).not.toBe(`${chatId}-b0`);
    const logged = events.filter((e) => e.type === 'chat.message') as Array<{
      role: string;
      branchId?: string;
    }>;
    expect(logged.map((e) => e.role)).toEqual(['user', 'assistant']);
    expect(logged.every((e) => e.branchId === forkTrack)).toBe(true);
    daemon.shutdown();
  });

  it('puts what other modules record during a fork’s first turn on the fork’s track', async () => {
    const { daemon, folder } = setup({ turnDelayMs: 250 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const first = readBack(daemon, chatId).find(
      (e) => e.type === 'chat.message' && e.role === 'user',
    ) as { seq: number };

    const appended = vi.spyOn(daemon.chatLog, 'append');
    const forked = forkAt(daemon, { chatId, seq: first.seq, message: 'rephrased', localId: 'l2' });
    await tick(100);
    const forkTrack = daemon.branches.graph(chatId).activeBranchId;
    expect(forkTrack).not.toBe(`${chatId}-b0`);
    daemon.permissionMode.automatic(chatId, 'plan');
    daemon.permissions.inject(chatId, 'Bash', 'ls');
    await forked;

    const branchOf = (kind: string) =>
      appended.mock.calls
        .filter(([, body]) => (body as { k: string }).k === kind)
        .map(([, , o]) => (o as { branchId?: string } | undefined)?.branchId);
    expect(branchOf('permission.mode')).toEqual([forkTrack]);
    expect(branchOf('permission.request')).toEqual([forkTrack]);
    daemon.shutdown();
  });

  it('reports no tool in flight once the turn is over', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'work', localId: 'l1' });
    await daemon['runs'].get(chatId);
    const facts = daemon.hostFacts.snapshot().chats.find((c) => c.chatId === chatId);
    expect(facts?.toolSince ?? null).toBeNull();
    daemon.shutdown();
  });
});
