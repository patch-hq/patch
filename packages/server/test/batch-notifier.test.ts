// Batch notifier (spec/14 § Batch mode, spec/09 § Batch check-in).

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { NotifyEvent, WireEvent } from '@patch/wire';
import { BATCH_NOTIFY_CHAT_ID, SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatState } from '../src/chat-state.js';
import { markAway, stateRig } from './helpers/chat-state-rig.js';
import { observe } from './helpers/observe.js';
import { BatchStore } from '../src/batch/store.js';
import { BatchNotifier } from '../src/notifications/batch.js';
import type { NotificationRouter, RouteOptions } from '../src/notifications/router.js';
import { createHostFacts } from './support/turn-facts.js';

const logger = pino({ level: 'silent' });

function spawned(chatId: string): WireEvent {
  return {
    type: 'chat.spawned',
    chatId,
    hostId: 'hetzner',
    folder: '/home/tom/projects/bed-planner',
    seq: 1,
    ts: 0,
  } as WireEvent;
}

function state(chatId: string, over: Partial<Record<string, unknown>> = {}): WireEvent {
  return {
    type: 'chat.state',
    chatId,
    hostId: 'hetzner',
    activity: 'idle',
    permissionMode: 'auto',
    folder: '/home/tom/projects/bed-planner',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    ...over,
  } as WireEvent;
}

interface Routed {
  event: NotifyEvent;
  opts: RouteOptions;
}

describe('BatchNotifier', () => {
  let dir: string;
  let chats: ChatState;
  let store: BatchStore;
  let notifier: BatchNotifier;
  let routed: Routed[];
  let now: number;
  let enabled: boolean;
  let pendingTimers: { cb: () => void; ms: number }[];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-batch-notifier-'));
    enabled = true;
    chats = (await stateRig({ logger })).state;
    hostFacts = createHostFacts();
    store = new BatchStore({ dataDir: dir, enabled: () => enabled, logger, nowMs: () => now });
    routed = [];
    pendingTimers = [];
    now = 1_000_000;
    const router = {
      route: async (event: NotifyEvent, opts: RouteOptions = {}) => {
        routed.push({ event, opts });
      },
    } as unknown as NotificationRouter;
    notifier = new BatchNotifier({
      store,
      chats,
      router,
      logger: { info: logger.info.bind(logger), warn: logger.warn.bind(logger) },
      now: () => now,
      setTimeout: (cb, ms) => {
        const handle = { cb, ms };
        pendingTimers.push(handle);
        return handle;
      },
      clearTimeout: (h) => {
        const idx = pendingTimers.indexOf(h as { cb: () => void; ms: number });
        if (idx >= 0) pendingTimers.splice(idx, 1);
      },
    });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** What production does: the registry's gate, then every reader sees the frame. */
  let hostFacts = createHostFacts();
  async function feed(event: WireEvent): Promise<void> {
    const chatId = (event as { chatId?: string }).chatId;
    if (chatId !== undefined) await chats.open(chatId);
    for (const f of hostFacts(event)) {
      const out = chats.gate(f);
      await chats.settled();
      await notifier.observe(out);
    }
  }

  async function seedRunning(chatId: string): Promise<void> {
    await feed(spawned(chatId));
    await feed(state(chatId, { activity: 'running' }));
  }

  /** Simulate the real timer firing at its scheduled time (the test has
   *  already advanced `now` to that point). */
  function fireDueTimer(): void {
    const due = pendingTimers.shift();
    if (!due) throw new Error('no timer armed');
    due.cb();
  }

  test('a user turn starting while a batch runs auto-joins its chat', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('c1');
    expect(store.current()?.members).toEqual(['c1']);
  });

  test('a machine-originated turn does not auto-join', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', turnOrigin: 'machine' }));
    expect(store.current()?.members).toEqual([]);
  });

  test('special threads never auto-join', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await feed(spawned(SPECIAL_THREAD_IDS.manager));
    await feed(state(SPECIAL_THREAD_IDS.manager, { activity: 'running' }));
    expect(store.current()?.members).toEqual([]);
  });

  test('with no batch running, chat activity is a no-op', async () => {
    await notifier.start();
    await seedRunning('c1');
    expect(store.current()).toBeNull();
  });

  test('a "time" check-in fires the timer and notifies once, wherever the user is', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('c1');
    now += 20 * 60_000;
    fireDueTimer();
    expect(store.current()?.checkedIn).toBe(true);
    expect(routed).toHaveLength(1);
    expect(routed[0]?.event.channel).toBeUndefined();
    for (const r of routed) {
      expect(r.event.chatId).toBe(BATCH_NOTIFY_CHAT_ID);
      expect(r.event.kind).toBe('batch');
      expect(r.event.message).toBe('Batch ready: 0 done, 1 still running');
    }
  });

  test('an "all-done" batch checks in the moment every member is ready, without waiting for the timer', async () => {
    store.start({ type: 'all-done' });
    await notifier.start();
    await seedRunning('c1');
    await seedRunning('c2');
    await feed(state('c1', { activity: 'idle' }));
    expect(store.current()?.checkedIn).toBe(false); // c2 still running
    await feed(state('c2', { activity: 'idle' }));
    expect(store.current()?.checkedIn).toBe(true);
    expect(routed).toHaveLength(1);
    expect(routed[0]?.event.message).toBe('Batch ready: 2 done, 0 still running');
  });

  test('"when all done" never fires the timer-only path early if members are still running', async () => {
    store.start({ type: 'all-done' });
    await notifier.start();
    await seedRunning('c1');
    now += 10 * 60_000;
    expect(routed).toEqual([]);
    // Still armed for the 30-min cap.
    expect(pendingTimers).toHaveLength(1);
  });

  test('a restored batch whose deadline already passed checks in immediately on start()', () => {
    store.start({ type: 'time', minutes: 15 });
    store.ensureMember('c1');
    now += 20 * 60_000; // past the 15-minute deadline, server was "down"
    const fresh = new BatchNotifier({
      store,
      chats,
      router: {
        route: async (e: NotifyEvent) => void routed.push({ event: e, opts: {} }),
      } as unknown as NotificationRouter,
      logger: { info: logger.info.bind(logger), warn: logger.warn.bind(logger) },
      now: () => now,
      setTimeout: (cb) => {
        cb(); // simulate the zero-delay fire a past deadline produces
        return {};
      },
      clearTimeout: () => undefined,
    });
    fresh.start();
    expect(store.current()?.checkedIn).toBe(true);
  });

  test('Check in now (BatchStore.checkIn directly) does not notify', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('c1');
    store.checkIn();
    await notifier.recomputeTriggers();
    expect(routed).toEqual([]);
    expect(store.current()?.checkedIn).toBe(true);
  });

  test('the batch ends once every ready member has been opened; a still-running one rolls over', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('done1');
    await seedRunning('running1');
    await feed(state('done1', { activity: 'idle' }));
    store.checkIn();
    store.markOpened('done1');
    await notifier.recomputeTriggers();
    expect(store.current()).toBeNull();
    expect(store.carryoverMembers()).toEqual(['running1']);
  });

  test('the batch does not end while a ready member remains unopened', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    store.checkIn();
    await notifier.recomputeTriggers();
    expect(store.current()).not.toBeNull();
  });
  test('an archived member leaves the batch and no longer blocks the ending', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('c1');
    await seedRunning('c2');
    await feed(state('c1', { activity: 'idle' }));
    await feed(state('c2', { activity: 'idle' }));
    store.checkIn();
    await feed(state('c2', { activity: 'idle', status: 'archived' }));
    expect(store.current()?.members).toEqual(['c1']);
    store.markOpened('c1');
    await notifier.recomputeTriggers();
    expect(store.current()).toBeNull();
  });

  test('an archived chat does not auto-join the batch', async () => {
    await feed(spawned('c3'));
    await feed(state('c3', { status: 'archived' }));
    store.start({ type: 'time', minutes: 20 });
    await feed(state('c3', { activity: 'running', status: 'archived' }));
    expect(store.current()?.members).toEqual([]);
  });

  test('hidden and snoozed chats never join, and one that becomes so leaves', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await feed(spawned('h'));
    await feed(state('h', { activity: 'running', hidden: true }));
    await feed(spawned('z'));
    await feed(state('z', { activity: 'running', snoozedUntil: Date.now() + 60_000 }));
    expect(store.current()?.members).toEqual([]);

    await seedRunning('c1');
    await seedRunning('c2');
    await feed(state('c1', { activity: 'running', hidden: true }));
    await feed(state('c2', { activity: 'running', snoozedUntil: Date.now() + 60_000 }));
    expect(store.current()?.members).toEqual([]);
  });

  test('turning the switch off ends a running batch and drops carry-over', async () => {
    store.start({ type: 'time', minutes: 20 });
    await notifier.start();
    await seedRunning('c1');
    enabled = false;
    await notifier.recomputeTriggers();
    expect(store.current()).toBeNull();
    expect(store.carryoverMembers()).toEqual([]);
    expect(pendingTimers).toHaveLength(0);
  });

  test('a batch restored on boot with the switch off is ended', async () => {
    store.start({ type: 'time', minutes: 20 });
    enabled = false;
    await notifier.start();
    expect(store.current()).toBeNull();
  });
});
