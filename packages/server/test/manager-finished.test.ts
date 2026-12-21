// Finished chats → the Manager (spec/06 § Finished chats), the server half:
// which chats count as finished and when a delivery is due. The turn itself
// is the home host's (`SpecialThread.deliverFinished`, tested there).

import { describe, test, expect, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SPECIAL_THREAD_IDS, type WireEvent } from '@patch/wire';
import { HELD_ROWS } from '../src/held-rows.js';
import type { ChatState } from '../src/chat-state.js';
import { stateRig } from './helpers/chat-state-rig.js';
import { createHostFacts } from './support/turn-facts.js';
import {
  ManagerFinishedCollector,
  IN_FLIGHT_STALE_MS,
  RETRY_AFTER_FAILURE_MS,
  type ManagerFinishedDeps,
} from '../src/manager-finished.js';
import { DEFAULT_SETTINGS, type AccountSettings } from '../src/settings.js';
import { goalSet } from './support/goal-set.js';

const logger = pino({ level: 'silent' });

function spawned(chatId: string, hostId = 'd1'): WireEvent {
  return { type: 'chat.spawned', chatId, hostId, folder: `/work/${chatId}` } as WireEvent;
}

function state(chatId: string, over: Partial<Record<string, unknown>> = {}): WireEvent {
  return {
    type: 'chat.state',
    chatId,
    hostId: 'd1',
    activity: 'idle',
    permissionMode: 'auto',
    folder: `/work/${chatId}`,
    lastUpdated: 0,
    ...over,
  } as WireEvent;
}

describe('ManagerFinishedCollector', () => {
  let chats: ChatState;
  let settings: AccountSettings;
  let delivered: {
    runId: string;
    chats: { chatId: string; name: string; hostName?: string }[];
    windowMinutes?: number;
  }[];
  let collector: ManagerFinishedCollector;
  let nowMs: number;
  let hostOnline: boolean;
  let hostTakes: boolean | undefined; // false: the home host has not described itself
  let reported: string[];
  let told: { message: string; localId: string }[];

  function make(over: Partial<ManagerFinishedDeps> = {}): ManagerFinishedCollector {
    return new ManagerFinishedCollector({
      chats,
      settings: () => settings,
      hostOnline: () => hostOnline,
      hostDescribed: () => hostTakes !== false,
      hostName: (id) => (id === 'd1' ? 'Studio Mac' : undefined),
      deliver: (_host, req) => delivered.push(req),
      tellManager: (_host, req) => {
        if (!hostOnline) throw new Error('offline');
        told.push(req);
      },
      reportFailure: (m) => reported.push(m),
      logger,
      now: () => nowMs,
      idGenerator: () => `run-${delivered.length}`,
      ...over,
    });
  }

  // Production feeds the same event stream to the registry first, then here.
  let hostFacts = createHostFacts('d1');
  async function emit(event: WireEvent): Promise<void> {
    const chatId = (event as { chatId?: string }).chatId;
    if (chatId !== undefined) await chats.open(chatId);
    for (const f of hostFacts(event)) {
      const out = chats.gate(f);
      await chats.settled();
      await collector.observe(out);
    }
  }

  async function finish(
    chatId: string,
    over: Partial<Record<string, unknown>> = {},
  ): Promise<void> {
    await emit(spawned(chatId));
    await emit(state(chatId, { activity: 'running' }));
    await emit(state(chatId, { activity: 'idle', ...over }));
  }

  const ids = (i: number): string[] => delivered[i]!.chats.map((c) => c.chatId);

  beforeEach(async () => {
    hostFacts = createHostFacts('d1');
    chats = (await stateRig({ logger, now: () => nowMs })).state;
    delivered = [];
    hostOnline = true;
    hostTakes = true;
    settings = { ...DEFAULT_SETTINGS, managerWake: 'batched', managerWakeIntervalMinutes: 30 };
    nowMs = 1_700_000_000_000;
    reported = [];
    told = [];
    collector = make();
    await emit(spawned(SPECIAL_THREAD_IDS.manager));
  });

  test('the Manager row is read from the roster when many chats have pushed it out of memory', async () => {
    for (let i = 0; i < HELD_ROWS + 1; i++) await emit(spawned(`filler${i}`));
    expect(chats.held(SPECIAL_THREAD_IDS.manager)).toBeUndefined();
    await finish('c1');
    expect(await collector.sendNow()).toMatchObject({ outcome: 'sent' });
  });

  test('off by default', () => {
    expect(DEFAULT_SETTINGS.managerWake).toBe('off');
  });

  test('off: nothing is collected, so turning it on later sends no backlog', async () => {
    settings = { ...settings, managerWake: 'off' };
    await finish('c1');
    expect(collector.pendingChats()).toEqual([]);
    settings = { ...settings, managerWake: 'batched' };
    nowMs += 31 * 60_000;
    expect(await collector.tick()).toBe(false);
  });

  test('batched: one delivery per interval with every chat that finished, naming the interval', async () => {
    await finish('c1');
    await finish('c2');
    expect(await collector.tick()).toBe(false);
    nowMs += 30 * 60_000;
    expect(await collector.tick()).toBe(true);
    expect(ids(0)).toEqual(['c1', 'c2']);
    expect(delivered[0]!.windowMinutes).toBe(30);
    expect(delivered[0]!.chats[0]).toMatchObject({ hostId: 'd1', folder: '/work/c1' });
  });

  test('batched: nothing finished is no delivery', async () => {
    await emit(spawned('c1'));
    await emit(state('c1'));
    nowMs += 60 * 60_000;
    expect(await collector.tick()).toBe(false);
    expect(delivered).toEqual([]);
  });

  test('each one: a delivery as the chat finishes, with no interval', async () => {
    settings = { ...settings, managerWake: 'each' };
    await finish('c1');
    expect(ids(0)).toEqual(['c1']);
    expect(delivered[0]!.windowMinutes).toBeUndefined();
  });

  test('deliveries never overlap: a chat finishing meanwhile goes in the next one', async () => {
    settings = { ...settings, managerWake: 'each' };
    await finish('c1');
    await finish('c2');
    expect(delivered).toHaveLength(1);
    await collector.onResult({ runId: 'run-0', delivered: 1 });
    expect(await collector.tick()).toBe(true);
    expect(ids(1)).toEqual(['c2']);
  });

  test('a delivery that never reports back: its chats go again after a pause, and the user is told', async () => {
    settings = { ...settings, managerWake: 'each' };
    await finish('c1');
    await finish('c2');
    expect(await collector.tick()).toBe(false);
    nowMs += IN_FLIGHT_STALE_MS + 1;
    expect(await collector.tick()).toBe(false);
    expect(collector.pendingChats()).toEqual(['c1', 'c2']);
    expect(reported).toEqual([
      'Finished chats were not delivered to the Manager: the Manager’s home host did not answer. Patch will try again.',
    ]);
    nowMs += RETRY_AFTER_FAILURE_MS;
    expect(await collector.tick()).toBe(true);
    expect(ids(1)).toEqual(['c1', 'c2']);
  });

  test('a chat running again when a failed delivery is retried is left out of the retry', async () => {
    settings = { ...settings, managerWake: 'each' };
    await finish('c1');
    await emit(state('c1', { activity: 'running' }));
    await collector.onResult({ runId: 'run-0', delivered: 0, error: 'boom', recorded: true });
    expect(collector.pendingChats()).toEqual(['c1']);
    nowMs += RETRY_AFTER_FAILURE_MS;
    expect(await collector.tick()).toBe(false);
    expect(delivered).toHaveLength(1);
  });

  test('a refused delivery keeps its chats; the thread already says so, so no notification', async () => {
    await finish('c1');
    nowMs += 30 * 60_000;
    await collector.tick();
    await finish('c2');
    await collector.onResult({ runId: 'run-0', delivered: 0, error: 'boom', recorded: true });
    expect(collector.pendingChats()).toEqual(['c1', 'c2']);
    expect(reported).toEqual([]);
    // Batched: the retry does not wait for the next interval, only the pause.
    expect(await collector.tick()).toBe(false);
    nowMs += RETRY_AFTER_FAILURE_MS;
    expect(await collector.tick()).toBe(true);
    expect(ids(1)).toEqual(['c1', 'c2']);
    await collector.onResult({ runId: 'run-1', delivered: 2 });
    expect(collector.pendingChats()).toEqual([]);
  });

  test('a failure the thread could not record is notified, once per run of failures', async () => {
    settings = { ...settings, managerWake: 'each' };
    await finish('c1');
    await collector.onResult({
      runId: 'run-0',
      delivered: 0,
      error: 'this host does not run the Manager',
    });
    nowMs += RETRY_AFTER_FAILURE_MS;
    await collector.tick();
    await collector.onResult({
      runId: 'run-1',
      delivered: 0,
      error: 'this host does not run the Manager',
    });
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('this host does not run the Manager');
    expect(collector.pendingChats()).toEqual(['c1']);
  });

  test('a delivery that cannot be sent at all keeps its chats', async () => {
    settings = { ...settings, managerWake: 'each' };
    collector = make({
      deliver: () => {
        throw new Error('the Manager has no home host');
      },
    });
    await finish('c1');
    expect(collector.pendingChats()).toEqual(['c1']);
    expect(reported[0]).toContain('the Manager has no home host');
  });

  test('a failed delivery to a Manager disabled meanwhile is not kept', async () => {
    settings = { ...settings, managerWake: 'each' };
    await finish('c1');
    await emit(spawned(SPECIAL_THREAD_IDS.manager));
    await emit(state(SPECIAL_THREAD_IDS.manager, { disabled: true }));
    await collector.onResult({ runId: 'run-0', delivered: 0, error: 'the Manager is disabled' });
    expect(collector.pendingChats()).toEqual([]);
    expect(reported).toEqual([]);
  });

  test('an offline home host keeps the chats for when it is back', async () => {
    settings = { ...settings, managerWake: 'each' };
    hostOnline = false;
    await finish('c1');
    expect(delivered).toEqual([]);
    hostOnline = true;
    expect(await collector.tick()).toBe(true);
    expect(ids(0)).toEqual(['c1']);
  });

  test('left out: stopped, goal running, snoozed, hidden, archived, special threads', async () => {
    await finish('stopped', { stoppedBy: 'user' });
    await finish('goal', { goalSet: goalSet() });
    await finish('snoozed', { snoozedUntil: nowMs + 60_000 });
    await finish('hidden', { hidden: true });
    await finish('archived', { status: 'archived' });
    await finish(SPECIAL_THREAD_IDS.manager);
    expect(collector.pendingChats()).toEqual([]);
  });

  test('a chat waiting on the user joins the batch, goal or not', async () => {
    await emit(spawned('asks'));
    await emit(state('asks', { activity: 'running', goalSet: goalSet() }));
    await emit(state('asks', { activity: 'awaiting-permission', goalSet: goalSet() }));
    expect(collector.pendingChats()).toEqual(['asks']);
    nowMs += 30 * 60_000;
    expect(await collector.tick()).toBe(true);
    expect(ids(0)).toEqual(['asks']);
  });

  test('a chat waiting on the user is dropped once it is answered and runs again', async () => {
    await emit(spawned('asks'));
    await emit(state('asks', { activity: 'running', goalSet: goalSet() }));
    await emit(state('asks', { activity: 'awaiting-permission', goalSet: goalSet() }));
    await emit(state('asks', { activity: 'running', goalSet: goalSet() }));
    expect(collector.pendingChats()).toEqual([]);
  });

  test('a waiting chat that is snoozed or hidden is still left out', async () => {
    for (const [id, over] of [
      ['snoozed', { snoozedUntil: nowMs + 60_000 }],
      ['hidden', { hidden: true }],
    ] as const) {
      await emit(spawned(id));
      await emit(state(id, { activity: 'running', ...over }));
      await emit(state(id, { activity: 'awaiting-permission', ...over }));
    }
    expect(collector.pendingChats()).toEqual([]);
  });

  test('a chat that starts running again before the delivery is dropped', async () => {
    await finish('c1');
    await emit(state('c1', { activity: 'running' }));
    nowMs += 31 * 60_000;
    expect(await collector.tick()).toBe(false);
  });

  test('an idle chat whose goals are met, given up or cleared counts as finished', async () => {
    for (const [id, ended] of [
      ['g1', goalSet('met')],
      ['g2', goalSet('impossible')],
      ['g3', null],
    ] as const) {
      await emit(spawned(id));
      await emit(state(id, { activity: 'running', goalSet: goalSet() }));
      await emit(state(id, { activity: 'idle', goalSet: goalSet() }));
      expect(collector.pendingChats()).not.toContain(id);
      // The host ends the goals in a later frame, the chat already idle.
      await emit(state(id, { activity: 'idle', goalSet: ended }));
      expect(collector.pendingChats()).toContain(id);
    }
    // Goals cleared while the chat is still running do not finish it.
    await emit(spawned('g4'));
    await emit(state('g4', { activity: 'running', goalSet: goalSet() }));
    await emit(state('g4', { activity: 'running', goalSet: null }));
    expect(collector.pendingChats()).not.toContain('g4');
  });

  test('at delivery every check is run again: snoozed, hidden, archived, deleted, running, goal', async () => {
    for (const id of ['ok', 'snoozed', 'hidden', 'archived', 'deleted', 'running', 'goal']) {
      await finish(id);
    }
    await emit(state('snoozed', { snoozedUntil: nowMs + 60 * 60_000 }));
    await emit(state('hidden', { hidden: true }));
    await emit(state('archived', { status: 'archived' }));
    await emit(state('deleted', { status: 'deleted' }));
    await emit(state('running', { activity: 'running' }));
    await emit(state('goal', { goalSet: goalSet() }));
    nowMs += 31 * 60_000;
    await collector.tick();
    expect(ids(0)).toEqual(['ok']);
  });

  test('names the host, and an unnamed chat by its folder’s last part', async () => {
    await finish('c1');
    await collector.sendNow();
    expect(delivered[0]!.chats[0]).toMatchObject({ name: 'c1', hostName: 'Studio Mac' });
  });

  test('pending chats and the batch clock survive a restart', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'mf-')), 'manager-finished.json');
    collector = make({ path });
    await finish('c1');
    await finish('c2');
    nowMs += 10 * 60_000;
    collector = make({ path });
    expect(collector.pendingChats()).toEqual(['c1', 'c2']);
    // The clock kept running: 20 more minutes is the interval, not 30.
    nowMs += 20 * 60_000;
    expect(await collector.tick()).toBe(true);
    expect(ids(0)).toEqual(['c1', 'c2']);
    // Unconfirmed when the server stops: still there after it starts.
    collector = make({ path });
    expect(collector.pendingChats()).toEqual(['c1', 'c2']);
    expect(existsSync(`${path}.tmp`)).toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ version: 3 });
  });

  test('an unreadable file is logged and the collector starts empty', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'mf-')), 'manager-finished.json');
    writeFileSync(path, '{not json');
    const errors: string[] = [];
    collector = make({
      path,
      logger: { info: () => {}, warn: () => {}, error: (_o: unknown, m: string) => errors.push(m) },
    } as Partial<ManagerFinishedDeps>);
    expect(collector.pendingChats()).toEqual([]);
    expect(errors).toEqual(['manager-finished: pending chats file is unreadable, starting empty']);
    await finish('c1');
    expect(JSON.parse(readFileSync(path, 'utf8')).pending).toEqual(['c1']);
  });

  test('a chat given a goal after it finished is dropped at delivery', async () => {
    await finish('c1');
    await finish('c2');
    await emit(state('c1', { activity: 'idle', goalSet: goalSet() }));
    nowMs += 31 * 60_000;
    await collector.tick();
    expect(ids(0)).toEqual(['c2']);
  });

  test('a disabled Manager is sent nothing and nothing is kept', async () => {
    await emit(spawned(SPECIAL_THREAD_IDS.manager));
    await emit(state(SPECIAL_THREAD_IDS.manager, { disabled: true }));
    await finish('c1');
    nowMs += 31 * 60_000;
    expect(await collector.tick()).toBe(false);
    expect(collector.pendingChats()).toEqual([]);
  });

  test('send now: delivers before the interval, without naming one', async () => {
    await finish('c1');
    expect(await collector.sendNow()).toEqual({ outcome: 'sent', chats: 1 });
    expect(delivered[0]!.windowMinutes).toBeUndefined();
  });

  test('send now names what happened: nothing waiting, in flight, sent, refused', async () => {
    expect(await collector.sendNow()).toEqual({ outcome: 'nothing-waiting' });
    await finish('c1');
    await finish('c2');
    expect(await collector.sendNow()).toEqual({ outcome: 'sent', chats: 2 });
    expect(await collector.sendNow()).toEqual({ outcome: 'in-flight', chats: 2 });
    await collector.onResult({ runId: 'run-0', delivered: 2 });
    await finish('c3');
    hostOnline = false;
    expect(await collector.sendNow()).toEqual({
      outcome: 'refused',
      reason: 'the Manager’s home host is offline',
    });
    settings = { ...settings, managerWake: 'off' };
    expect(await collector.sendNow()).toEqual({
      outcome: 'refused',
      reason: 'finished chats are off',
    });
  });

  test('batched after a quiet spell: the window starts when the first chat joins, not at the last delivery', async () => {
    await finish('c1');
    nowMs += 30 * 60_000;
    expect(await collector.tick()).toBe(true);
    await collector.onResult({ runId: 'run-0', delivered: 1 });
    // Hours pass with nothing finishing.
    nowMs += 5 * 60 * 60_000;
    expect(await collector.tick()).toBe(false);
    await finish('c2');
    // The first finish after the quiet waits the full interval.
    expect(await collector.tick()).toBe(false);
    nowMs += 29 * 60_000;
    await finish('c3');
    expect(await collector.tick()).toBe(false);
    nowMs += 60_000;
    expect(await collector.tick()).toBe(true);
    expect(ids(1)).toEqual(['c2', 'c3']);
  });

  test('the window closes when the batch empties: a chat that ran again does not keep it open', async () => {
    await finish('c1');
    await emit(state('c1', { activity: 'running' }));
    nowMs += 40 * 60_000;
    await emit(state('c1', { activity: 'idle' }));
    expect(await collector.tick()).toBe(false);
    nowMs += 30 * 60_000;
    expect(await collector.tick()).toBe(true);
  });

  test('the window start survives a restart', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'mf-')), 'manager-finished.json');
    collector = make({ path });
    nowMs += 3 * 60 * 60_000;
    await finish('c1');
    nowMs += 20 * 60_000;
    collector = make({ path });
    expect(await collector.tick()).toBe(false);
    nowMs += 10 * 60_000;
    expect(await collector.tick()).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      version: 3,
      windowStartedAt: null,
    });
  });

  test('a file from the first release loads: its chats and their clock are kept', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'mf-')), 'manager-finished.json');
    await emit(spawned('c1'));
    writeFileSync(
      path,
      JSON.stringify({ version: 1, pending: ['c1'], lastDeliveryAt: nowMs - 25 * 60_000 }),
    );
    collector = make({ path });
    expect(collector.pendingChats()).toEqual(['c1']);
    expect(await collector.tick()).toBe(false);
    nowMs += 5 * 60_000;
    expect(await collector.tick()).toBe(true);
  });

  test('a home host that has not described itself yet is waited for, silently', async () => {
    settings = { ...settings, managerWake: 'each' };
    hostTakes = false;
    await finish('c1');
    expect(delivered).toEqual([]);
    expect(reported).toEqual([]);
    hostTakes = true;
    expect(await collector.tick()).toBe(true);
  });

  test('status: what is waiting, what is being sent, and the last delivery', async () => {
    expect(await collector.status()).toEqual({ waiting: 0, sending: 0, lastSent: null });
    await finish('c1');
    await finish('c2');
    expect(await collector.status()).toEqual({ waiting: 2, sending: 0, lastSent: null });
    await collector.sendNow();
    await finish('c3');
    expect(await collector.status()).toEqual({ waiting: 1, sending: 2, lastSent: null });
    nowMs += 1000;
    await collector.onResult({ runId: 'run-0', delivered: 2 });
    expect(await collector.status()).toEqual({
      waiting: 1,
      sending: 0,
      lastSent: { at: nowMs, chats: 2 },
    });
  });

  describe('moved on: the user writes to a chat the Manager was told finished', () => {
    async function tellManagerAbout(chatId: string): Promise<void> {
      settings = { ...settings, managerWake: 'each', timezone: 'Europe/London' };
      await finish(chatId, { name: 'WhatsApp bridge' });
      await collector.onResult({ runId: 'run-0', delivered: 1 });
    }

    test('the Manager is sent one visible turn naming the chat and when the user wrote', async () => {
      await tellManagerAbout('c1');
      nowMs += 12 * 60_000;
      await emit(state('c1', { activity: 'running', lastUserActivity: nowMs }));
      expect(told).toEqual([]);
      await collector.tick();
      expect(told).toHaveLength(1);
      expect(told[0]!.message).toContain('Moved on · "WhatsApp bridge"');
      expect(told[0]!.message).toContain('the user wrote to it at');
      expect(told[0]!.message).toContain('(chat c1)');
      await emit(state('c1', { activity: 'idle', lastUserActivity: nowMs + 1 }));
      await collector.tick();
      expect(told).toHaveLength(1);
    });

    test('a chat run again by something other than the user is not news', async () => {
      await tellManagerAbout('c1');
      const before = nowMs - 60_000;
      nowMs += 5 * 60_000;
      await emit(state('c1', { activity: 'running', lastUserActivity: before }));
      await collector.tick();
      expect(told).toEqual([]);
    });

    test('a host that does not say when the user last wrote sends nothing', async () => {
      await tellManagerAbout('c1');
      nowMs += 5 * 60_000;
      await emit(state('c1', { activity: 'running', lastUpdated: nowMs }));
      await collector.tick();
      expect(told).toEqual([]);
    });

    test('a chat never delivered is not watched', async () => {
      await emit(spawned('c2'));
      await emit(state('c2', { activity: 'running', lastUserActivity: nowMs + 1 }));
      await collector.tick();
      expect(told).toEqual([]);
    });

    test('kept while the home host is offline, sent when it is back', async () => {
      await tellManagerAbout('c1');
      hostOnline = false;
      nowMs += 60_000;
      await emit(state('c1', { activity: 'running', lastUserActivity: nowMs }));
      await collector.tick();
      expect(told).toEqual([]);
      hostOnline = true;
      await collector.tick();
      expect(told).toHaveLength(1);
    });

    test('what the Manager was told survives a restart', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'mf-told-'));
      const path = join(dir, 'manager-finished.json');
      collector = make({ path });
      await tellManagerAbout('c1');
      collector = make({ path });
      nowMs += 60_000;
      await emit(state('c1', { activity: 'running', lastUserActivity: nowMs }));
      await collector.tick();
      expect(told).toHaveLength(1);
    });

    test('no account time zone: kept and said in the log, the tick does not throw', async () => {
      await tellManagerAbout('c1');
      settings = { ...settings, timezone: '' };
      nowMs += 60_000;
      await emit(state('c1', { activity: 'running', lastUserActivity: nowMs }));
      await expect(collector.tick()).resolves.toBeDefined();
      expect(told).toEqual([]);
      settings = { ...settings, timezone: 'Europe/London' };
      await collector.tick();
      expect(told).toHaveLength(1);
    });

    test('a version 2 file still loads', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'mf-v2-'));
      const path = join(dir, 'manager-finished.json');
      writeFileSync(
        path,
        JSON.stringify({ version: 2, pending: ['c9'], windowStartedAt: nowMs, lastSent: null }),
      );
      collector = make({ path });
      expect(collector.pendingChats()).toEqual(['c9']);
    });
  });
});
