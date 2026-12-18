// Queueing modes — spec/08 § Queueing: parallel, queue (concurrency + key),
// append (idle timeout / reset time / reset length).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatActivity, WireEvent } from '@patch/wire';
import type { TurnPhase } from '../src/chat-status.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import { JobStore } from '../src/jobs/store.js';
import type { Job } from '../src/jobs/types.js';
import { withStatus } from './support/turn-facts.js';

const silentLogger = pino({ level: 'silent' });
const JOB_ID = 'j_00000000000000000000000077';

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB_ID,
    name: 'q',
    enabled: true,
    trigger: {
      type: 'webhook',
      address: 'a_test',
    },
    filter: null,
    action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const continueAction = {
  type: 'continue' as const,
  hostId: 'd1',
  folder: '/work',
  prompt: 'go',
};

function stateEvent(chatId: string, activity: ChatActivity): WireEvent {
  return withStatus({
    type: 'chat.state',
    chatId,
    activity,
    lastUpdated: 1,
    permissionMode: 'bypassPermissions',
  }) as WireEvent;
}

describe('job queueing modes', () => {
  let dir: string;
  let now: number;
  let link: InProcessHostLink;
  let disp: JobDispatcher;
  let activity: Map<string, TurnPhase>;
  beforeEach(async () => {
    activity = new Map();
    dir = mkdtempSync(join(tmpdir(), 'patch-queueing-'));
    now = 1_000_000;
    link = new InProcessHostLink();
    let n = 0;
    disp = new JobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: () => `id${++n}`,
      nowMs: () => now,
      chatPhase: (id) => activity.get(id) ?? null,
    });
  });
  afterEach(async () => {
    disp.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const spawned = (): string[] =>
    link.sent.flatMap((s) => (s.event.type === 'chat.spawn_request' ? [s.event.chatId] : []));
  const inputs = (): string[] =>
    link.sent.flatMap((s) => (s.event.type === 'chat.input' ? [s.event.chatId] : []));

  it('parallel sends every fire at once', async () => {
    const job = makeJob({ queueing: { mode: 'parallel' } });
    for (let i = 0; i < 4; i++)
      expect((await disp.dispatch(job, { i }, 'webhook')).status).toBe('sent');
    expect(disp.counts(JOB_ID)).toEqual({ inFlight: 0, queued: 0 });
  });

  it('queue defaults to one at a time', async () => {
    const job = makeJob({ queueing: { mode: 'queue' } });
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('sent');
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('queued');
  });

  it('queue honours its concurrency', async () => {
    const job = makeJob({ queueing: { mode: 'queue', concurrency: 2 } });
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('sent');
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('sent');
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('queued');
    expect(disp.queue(JOB_ID).concurrency).toBe(2);
  });

  it('a keyed queue limits per subject: different keys run together, the same key waits', async () => {
    const job = makeJob({ queueing: { mode: 'queue', key: '{{id}}' } });
    expect((await disp.dispatch(job, { id: 'a' }, 'webhook')).status).toBe('sent');
    expect((await disp.dispatch(job, { id: 'b' }, 'webhook')).status).toBe('sent');
    expect((await disp.dispatch(job, { id: 'a' }, 'webhook')).status).toBe('queued');
    expect((await disp.dispatch(job, { id: 'b' }, 'webhook')).status).toBe('queued');
    expect(disp.counts(JOB_ID)).toEqual({ inFlight: 2, queued: 2 });
  });

  it("a keyed queue releases a subject's waiting fire when that subject's chat finishes, not another's", async () => {
    const job = makeJob({ queueing: { mode: 'queue', key: '{{id}}' } });
    await disp.dispatch(job, { id: 'a' }, 'webhook');
    await disp.dispatch(job, { id: 'b' }, 'webhook');
    await disp.dispatch(job, { id: 'a' }, 'webhook');
    const [chatA, chatB] = spawned() as [string, string];
    await link.emit(stateEvent(chatB, 'running'));
    await link.emit(stateEvent(chatB, 'idle'));
    expect(spawned()).toHaveLength(2); // b finishing frees nothing for a
    await link.emit(stateEvent(chatA, 'running'));
    await link.emit(stateEvent(chatA, 'idle'));
    await disp.settled();
    expect(spawned()).toHaveLength(3);
  });

  it('a keyed queue refuses a fire whose key renders empty rather than falling back', async () => {
    const job = makeJob({ queueing: { mode: 'queue', key: '{{id}}' } });
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('rejected');
    expect(spawned()).toHaveLength(0);
  });

  describe('append', () => {
    const base = (q: Extract<NonNullable<Job['queueing']>, { mode: 'append' }>): Job =>
      makeJob({ action: continueAction, queueing: q });

    it('appends into one chat while no reset limit is hit', async () => {
      const job = base({ mode: 'append' });
      for (let i = 0; i < 3; i++) await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([`jobchat-${JOB_ID}`]);
      expect(inputs()).toEqual([`jobchat-${JOB_ID}`, `jobchat-${JOB_ID}`]);
    });

    it('starts a fresh chat after the idle timeout', async () => {
      const job = base({ mode: 'append', idleTimeoutMs: 60_000 });
      await disp.dispatch(job, {}, 'webhook');
      now += 59_000;
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toHaveLength(1);
      now += 60_000;
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([`jobchat-${JOB_ID}`, `jobchat-${JOB_ID}-g1`]);
    });

    it('idle timeout counts from the last fire, reset time from the chat start', async () => {
      const job = base({ mode: 'append', resetAfterMs: 100_000 });
      await disp.dispatch(job, {}, 'webhook');
      now += 60_000;
      await disp.dispatch(job, {}, 'webhook');
      now += 60_000; // 120s since start, only 60s since last fire
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([`jobchat-${JOB_ID}`, `jobchat-${JOB_ID}-g1`]);
    });

    it('starts a fresh chat after the reset length', async () => {
      const job = base({ mode: 'append', resetAfterMessages: 2 });
      for (let i = 0; i < 5; i++) await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([
        `jobchat-${JOB_ID}`,
        `jobchat-${JOB_ID}-g1`,
        `jobchat-${JOB_ID}-g2`,
      ]);
    });

    it('followActivity appends while the chat is working and starts fresh once it has finished', async () => {
      const job = base({ mode: 'append', followActivity: true });
      const g0 = `jobchat-${JOB_ID}`;
      await disp.dispatch(job, {}, 'webhook');
      now += 10 * 60_000;
      activity.set(g0, 'running');
      await disp.dispatch(job, {}, 'webhook'); // mid-turn: appended however long it has run
      expect(spawned()).toEqual([g0]);
      now += 25 * 60_000;
      activity.set(g0, 'idle'); // finished
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([g0, `${g0}-g1`]);
    });

    it('followActivity treats an idle chat that has only just been fired into as still starting', async () => {
      const job = base({ mode: 'append', followActivity: true });
      const g0 = `jobchat-${JOB_ID}`;
      await disp.dispatch(job, {}, 'webhook');
      activity.set(g0, 'idle'); // reported idle before its first turn
      now += 5_000;
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([g0]);
    });

    it('followActivity does not reset a chat whose state is unknown', async () => {
      const job = base({ mode: 'append', followActivity: true });
      await disp.dispatch(job, {}, 'webhook');
      now += 60 * 60_000;
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([`jobchat-${JOB_ID}`]);
    });

    it('followActivity still honours the other reset limits', async () => {
      const job = base({ mode: 'append', followActivity: true, resetAfterMessages: 1 });
      const g0 = `jobchat-${JOB_ID}`;
      await disp.dispatch(job, {}, 'webhook');
      activity.set(g0, 'running');
      await disp.dispatch(job, {}, 'webhook');
      expect(spawned()).toEqual([g0, `${g0}-g1`]);
    });

    it('resets per subject when the action is keyed', async () => {
      const job = makeJob({
        action: { ...continueAction, key: '{{id}}' },
        queueing: { mode: 'append', resetAfterMessages: 1 },
      });
      await disp.dispatch(job, { id: 'a' }, 'webhook');
      await disp.dispatch(job, { id: 'b' }, 'webhook');
      await disp.dispatch(job, { id: 'a' }, 'webhook');
      expect(spawned()).toEqual([
        `jobchat-${JOB_ID}-a`,
        `jobchat-${JOB_ID}-b`,
        `jobchat-${JOB_ID}-a-g1`,
      ]);
    });

    it('keeps its generation across a restart', async () => {
      const job = base({ mode: 'append', resetAfterMessages: 1 });
      await disp.dispatch(job, {}, 'webhook');
      await disp.dispatch(job, {}, 'webhook'); // g1
      disp.close();
      const link2 = new InProcessHostLink();
      const disp2 = new JobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: link2,
        logger: silentLogger,
        idGenerator: () => 'x',
        nowMs: () => now,
        chatExists: () => true,
      });
      await disp2.dispatch(job, {}, 'webhook'); // g2
      const ids = link2.sent.flatMap((s) =>
        s.event.type === 'chat.spawn_request' || s.event.type === 'chat.input'
          ? [s.event.chatId]
          : [],
      );
      expect(ids).toEqual([`jobchat-${JOB_ID}-g2`]);
      disp2.close();
    });
  });
});

describe('queueing validation in the store', () => {
  let dir: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-queueing-store-'));
  });
  afterEach(async () => rmSync(dir, { recursive: true, force: true }));

  const body = {
    name: 'x',
    trigger: { type: 'webhook' as const, check: { type: 'none' as const } },
    action: { type: 'spawn' as const, hostId: 'd1', folder: '/w', prompt: 'p' },
  };
  const open = (): JobStore => new JobStore({ dataDir: dir, logger: silentLogger, watch: false });

  it('stores a queueing mode and clears it with null', async () => {
    const store = open();
    const job = store.create({ ...body, queueing: { mode: 'queue', concurrency: 3 } });
    expect(store.get(job.id)?.queueing).toEqual({ mode: 'queue', concurrency: 3 });
    expect(store.patch(job.id, { queueing: null }).queueing).toBeUndefined();
    store.close?.();
  });

  it('refuses queueing together with concurrency', async () => {
    const store = open();
    expect(() => store.create({ ...body, concurrency: 1, queueing: { mode: 'queue' } })).toThrow(
      /both set the job limit/,
    );
    store.close?.();
  });

  it('refuses append on a non-continue action, including via a patch of the action', async () => {
    const store = open();
    expect(() => store.create({ ...body, queueing: { mode: 'append' } })).toThrow(/continue/);
    const job = store.create({
      ...body,
      action: { type: 'continue', hostId: 'd1', folder: '/w', prompt: 'p' },
      queueing: { mode: 'append' },
    });
    expect(() => store.patch(job.id, { action: body.action })).toThrow(/continue/);
    store.close?.();
  });
});
