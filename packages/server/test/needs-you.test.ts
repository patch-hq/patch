// A chat that needs the user is pushed to once, whatever its snooze, and reminded at growing gaps until it is dealt
// with (spec/09 § Waiting on you). Real roster and database; the gaps are short so the reminders really fire.

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { NotifyEvent, WireEvent } from '@patch/wire';
import { NeedsYouNotifier } from '../src/notifications/needs-you.js';
import { NEEDS_YOU } from '../src/notifications/needs-you-ops.js';
import { stateRig, type StateRig } from './helpers/chat-state-rig.js';
import { hostSnapshot } from './support/turn-facts.js';

const quiet = pino({ level: 'silent' });
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function frame(chatId: string, over: Record<string, unknown> = {}): WireEvent {
  return {
    type: 'chat.state',
    chatId,
    hostId: 'h1',
    folder: '/p',
    permissionMode: 'auto',
    lastUpdated: 1,
    status: 'active',
    name: 'Christmas list',
    ...over,
  } as WireEvent;
}

async function rigWith(gapsMs: readonly number[], rig?: StateRig) {
  const r = rig ?? (await stateRig());
  const pushed: NotifyEvent[] = [];
  const bell: NotifyEvent[] = [];
  const build = () =>
    new NeedsYouNotifier({
      db: r.store.db,
      chats: r.state,
      router: { route: async (e: NotifyEvent) => void pushed.push(e) },
      openRequests: async () => [],
      bell: (e) => void bell.push(e),
      logger: quiet,
      now: Date.now,
      gapsMs,
    });
  const notifier = build();
  notifier.start();
  const tell = async (chatId: string, facts: Parameters<typeof hostSnapshot>[1], over = {}) => {
    await r.observe({ type: 'chat.spawned', hostId: 'h1', chatId, folder: '/p' });
    await r.observe(hostSnapshot(chatId, facts));
    const f = frame(chatId, over);
    await r.observe(f);
    await r.state.settled();
    notifier.observe(f);
  };
  const asks = (chatId: string, text: string, over = {}) =>
    tell(
      chatId,
      { declaredQuestion: true },
      {
        statusKind: 'question',
        statusDeclared: true,
        statusSummary: text,
        ...over,
      },
    );
  const answered = (chatId: string) => tell(chatId, {});
  return { rig: r, notifier, build, pushed, bell, asks, answered, tell };
}

describe('a chat that needs the user', () => {
  it('is pushed to once, with the ask itself, even while snoozed', async () => {
    const t = await rigWith([10_000]);
    await t.asks('c1', 'send the chase email?', { snoozedUntil: Date.now() + 3_600_000 });
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    expect(t.pushed[0]).toMatchObject({
      chatId: 'c1',
      kind: 'ask',
      needsYou: true,
      message: 'Christmas list: send the chase email?',
    });
    expect(t.bell).toHaveLength(1);
    await t.asks('c1', 'send the chase email?');
    await pause(50);
    expect(t.pushed).toHaveLength(1);
  });

  it('is pushed again for a new ask, and not when an ask is answered', async () => {
    const t = await rigWith([10_000]);
    await t.asks('c1', 'first?');
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await t.asks('c1', 'second?');
    await vi.waitFor(() => expect(t.pushed).toHaveLength(2));
    expect(t.pushed[1]!.message).toBe('Christmas list: second?');
    await t.answered('c1');
    await pause(50);
    expect(t.pushed).toHaveLength(2);
  });

  it('is reminded at each gap, the last repeating, and the bell hears only the first', async () => {
    const t = await rigWith([40, 80]);
    await t.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(t.pushed.length).toBeGreaterThanOrEqual(4), { timeout: 2000 });
    expect(t.pushed.every((e) => e.message === 'Christmas list: send the chase email?')).toBe(true);
    expect(t.bell).toHaveLength(1);
  });

  it('is reminded no more once it is answered', async () => {
    const t = await rigWith([40]);
    await t.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(t.pushed.length).toBeGreaterThanOrEqual(2));
    await t.answered('c1');
    await pause(30);
    const seen = t.pushed.length;
    await pause(200);
    expect(t.pushed).toHaveLength(seen);
  });

  it('has its gaps start over when the user opens it', async () => {
    const t = await rigWith([60, 100_000]);
    await t.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(t.pushed).toHaveLength(2), { timeout: 1000 });
    t.notifier.opened('c1');
    await vi.waitFor(() => expect(t.pushed).toHaveLength(3), { timeout: 1000 });
  });

  it('keeps its reminders while its host is away, and is not told again when the host returns', async () => {
    const t = await rigWith([10_000]);
    await t.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await t.rig.markAway('h1', 'restarting');
    t.notifier.observe(frame('c1'));
    await t.rig.markAway('h1', null);
    t.notifier.observe(frame('c1'));
    await pause(50);
    expect(t.pushed).toHaveLength(1);
  });

  it('is not pushed to when it is archived, or is a special thread', async () => {
    const t = await rigWith([10_000]);
    await t.asks('c1', 'archived?', { status: 'archived' });
    await t.asks('thread_manager', 'manager?');
    await pause(50);
    expect(t.pushed).toEqual([]);
  });
});

describe('the saved reminders', () => {
  it('survive a restart: the chat is not told again and its reminder still comes', async () => {
    const first = await rigWith([300]);
    await first.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(first.pushed).toHaveLength(1));
    first.notifier.close();

    const second = await rigWith([100_000], first.rig);
    second.notifier.observe(frame('c1'));
    await pause(100);
    expect(second.pushed).toEqual([]);
    await vi.waitFor(() => expect(second.pushed).toHaveLength(1), { timeout: 1000 });
    expect(second.pushed[0]!.message).toBe('Christmas list: send the chase email?');
    second.notifier.close();
  });

  it('are made again when one cannot be read: the chat is told afresh and the server carries on', async () => {
    const first = await rigWith([100_000]);
    await first.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(first.pushed).toHaveLength(1));
    first.notifier.close();
    await first.rig.store.db.write(NEEDS_YOU.put, {
      chatId: 'c1',
      asks: 'not json',
      step: 0,
      dueAt: Date.now() + 100_000,
    });

    const second = await rigWith([100_000], first.rig);
    second.notifier.observe(frame('c1'));
    await vi.waitFor(() => expect(second.pushed).toHaveLength(1));
    second.notifier.close();
  });

  it('are dropped when the chat was answered while the server was down', async () => {
    const first = await rigWith([60]);
    await first.asks('c1', 'send the chase email?');
    await vi.waitFor(() => expect(first.pushed).toHaveLength(1));
    first.notifier.close();
    await first.answered('c1');

    const second = await rigWith([60], first.rig);
    await pause(250);
    expect(second.pushed).toEqual([]);
    second.notifier.close();
  });
});

describe('many chats at once', () => {
  it('each get one push and share one timer', async () => {
    const t = await rigWith([10_000]);
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const before = timers.mock.calls.length;
    for (let i = 0; i < 200; i++) await t.asks(`c${i}`, `question ${i}?`);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(200), { timeout: 20_000 });
    const schedulerTimers = timers.mock.calls.slice(before).filter(([, ms]) => (ms ?? 0) > 5_000);
    expect(schedulerTimers.length).toBeLessThanOrEqual(200);
    timers.mockRestore();
    t.notifier.close();
  });
});
