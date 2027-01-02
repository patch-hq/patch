// The rounds of work in an item's chat (spec/01 § Reading chats over A2A): which A2A status each gets, that one
// that has ended stays as it is, and the order and paging an app catches up by.

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { AppItemState, ChatSummary } from '@patch/wire';
import { roundOf, type Round, type Seen } from '../src/app-items/rounds.js';
import { AppItemStore, type StoredItem } from '../src/app-items/store.js';
import { AppTasks } from '../src/app-items/tasks.js';
import type { RecordedWork } from '../src/record-store.js';
import { planProblems } from './db/plan-check.js';
import { migratedDb, useTempDir } from './db/helpers.js';
import { registeredStatements } from '../src/db/registry.js';
import '../src/app-items/tasks-ops.js';
import { accountFolder, message, testStore } from './helpers/store.js';
import { row as chatRow } from './helpers/rows.js';

const silent = pino({ level: 'silent' });
const item = (posts: object[] = []) =>
  ({ ref: 'r', appId: 'a', id: 't1', chatId: 'c1', title: 'Bus game', posts }) as StoredItem;
const row = (state: string, more: object = {}, status: object = {}) =>
  ({
    status: 'active',
    activeBranchId: 'b0',
    ...more,
    chatStatus: { state, since: 1, ...status },
  }) as unknown as ChatSummary;
const work = (
  from: number,
  outcome: 'completed' | 'stopped' | 'failed' | 'interrupted' | null,
  said: number | null = from + 1,
): RecordedWork => ({
  turn: { id: `turn-${from}`, after: from - 1, outcome },
  said,
  through: from + 2,
});
const seen = (
  state: AppItemState,
  chat: ChatSummary | undefined,
  w: RecordedWork,
  posts?: object[],
) => ({ item: item(posts), row: chat, state, work: w }) as Seen;
const ENDED_AT = 500;
const next = (last: Round | undefined, s: Seen) => roundOf(last, last?.ended ? ENDED_AT : 0, s);

const working = next(undefined, seen('active', row('running'), work(1, null)))!;
const done = next(working, seen('done', row('idle'), work(1, 'completed')))!;

describe('roundOf', () => {
  it.each<[string, Seen, Partial<Round>]>([
    [
      'waits for the person',
      seen('pending', row('waiting_for_user'), work(1, null)),
      { state: 'INPUT_REQUIRED', ended: null },
    ],
    [
      'came to rest',
      seen('done', row('idle'), work(1, 'completed')),
      { state: 'COMPLETED', ended: 'stopped', said: 2 },
    ],
    [
      'ended with a result',
      seen('done', row('idle'), work(1, 'completed'), [{ at: 9, needs: null }]),
      { state: 'COMPLETED', ended: 'finished', result: { at: 9, needs: null } as never },
    ],
    [
      'ended asking for something in a post',
      seen('done', row('idle'), work(1, 'completed'), [{ at: 9, needs: 'Pick one' }]),
      { state: 'COMPLETED', ended: 'stopped', result: null },
    ],
    [
      'waits for a sign-in',
      seen('pending', row('waiting_for_sign_in'), work(1, null)),
      { state: 'AUTH_REQUIRED', ended: null },
    ],
    [
      'was stopped',
      seen('done', row('idle'), work(1, 'stopped')),
      { state: 'CANCELED', ended: 'canceled' },
    ],
    [
      'was archived',
      seen('done', row('idle', { status: 'archived' }), work(1, null)),
      { state: 'CANCELED', ended: 'canceled' },
    ],
    [
      'failed',
      seen('done', row('failed', {}, { message: 'No credit' }), work(1, 'failed')),
      { state: 'FAILED', ended: 'failed', reason: 'No credit' },
    ],
    [
      'was cut off as its computer went down',
      seen('done', row('idle'), work(1, 'interrupted')),
      { state: 'FAILED', ended: 'failed' },
    ],
    [
      'is held by a limit until the person acts',
      seen('done', row('paused', {}, { limit: {}, message: 'Limit' }), work(1, 'failed')),
      { state: 'INPUT_REQUIRED', ended: null, reason: 'Limit' },
    ],
    [
      'waits for a connection',
      seen('done', row('paused'), work(1, 'failed')),
      { state: 'WORKING', ended: null },
    ],
  ])('work that %s', (_name, s, want) => expect(next(working, s)).toMatchObject(want));

  it('has not ended until the end of its turn is in the record', () => {
    const named = row('idle', {}, { lastEnd: { turnId: 'x', cause: 'completed' } });
    const missing: RecordedWork = { turn: null, said: null, through: 3 };
    expect(next(working, seen('done', named, missing))).toMatchObject({
      state: 'WORKING',
      ended: null,
    });
    expect(next(working, seen('done', named, work(1, null)))).toMatchObject({ ended: null });
    expect(next(working, seen('done', named, work(1, 'completed')))).toMatchObject({
      ended: 'stopped',
    });
  });

  it('an offline computer leaves the status as it was, and says so', () => {
    const away = row('host_offline', {}, { away: 'offline' });
    const asked = next(working, seen('pending', row('waiting_for_user'), work(1, null)))!;
    expect(next(asked, seen('offline', away, work(1, null)))).toMatchObject({
      state: 'INPUT_REQUIRED',
      offline: true,
    });
    expect(next(working, seen('offline', away, work(1, null)))).toMatchObject({
      state: 'WORKING',
      offline: true,
    });
  });

  it('work that has ended stays as it was until the chat works again, which is a new round', () => {
    for (const s of [
      seen('done', row('idle'), work(1, 'completed')),
      seen('done', row('host_offline', {}, { away: 'offline' }), work(1, 'completed')),
      seen('done', row('idle', { status: 'archived' }), work(1, 'completed')),
      seen('done', undefined, { turn: null, said: null, through: -1 }),
    ]) {
      expect(next(done, s)).toBeNull();
    }
    const again = next(done, seen('active', row('running'), { ...work(1, 'completed'), said: 2 }))!;
    // The last round's words and result are not this one's.
    expect(again).toMatchObject({ state: 'WORKING', said: null, afterSeq: done.through });
    const result = [{ at: ENDED_AT - 1, needs: null }];
    expect(next(again, seen('done', row('idle'), work(5, 'completed'), result))).toMatchObject({
      ended: 'stopped',
      said: 6,
    });
  });

  it('a turn that began and ended between two looks is a round of its own', () => {
    expect(next(done, seen('done', row('idle'), work(5, 'completed')))).toMatchObject({
      state: 'COMPLETED',
      ended: 'stopped',
      said: 6,
    });
  });
});

describe('AppTasks', () => {
  async function rig() {
    let now = 1000;
    const dir = accountFolder();
    const account = await testStore(dir);
    const store = new AppItemStore({ dir, now: () => now, logger: silent });
    let ids = 0;
    const tasks = new AppTasks({
      db: account.db,
      store,
      roster: account.roster,
      records: account.records,
      subscriptions: { ofChat: () => [] },
      idGenerator: () => `task-${String(++ids).padStart(4, '0')}`,
      now: () => now,
      logger: silent,
    });
    const { app } = store.addApp({ name: 'To do' });
    const chat = (chatId: string, state: string, over: object = {}) =>
      account.roster.upsert({
        ...chatRow(chatId),
        status: 'active',
        branches: [],
        activeBranchId: 'b0',
        chatStatus: { state, since: 1 },
        ...over,
      } as never);
    const tie = async (id: string, chatId: string) => {
      store.tie(app.id, id, { chatId, title: id });
      await tasks.refresh(app.id, id);
    };
    const page = (over: object = {}) =>
      tasks.page({ appId: app.id, since: 0, after: null, limit: 50, ...over });
    return { account, store, tasks, app, chat, tie, page, at: (t: number) => void (now = t) };
  }

  it('pages every task once, newest first, by each filter', async () => {
    const { chat, tie, page } = await rig();
    for (let i = 0; i < 25; i++) {
      await chat(`c${i}`, i % 5 === 0 ? 'running' : 'idle');
      await tie(`t${i}`, `c${i}`);
    }
    const walk = async (over: object) => {
      const ids: string[] = [];
      let after: object | null = null;
      for (;;) {
        const { tasks, more, total } = await page({ ...over, after, limit: 4 });
        ids.push(...tasks.map((t) => t.itemId));
        if (!more) return { ids, total };
        after = { at: tasks.at(-1)!.statusAt, taskId: tasks.at(-1)!.taskId };
      }
    };
    // All were recorded in the same millisecond, so the order is by id alone.
    const all = await walk({});
    expect(all).toEqual({ ids: Array.from({ length: 25 }, (_, i) => `t${24 - i}`), total: 25 });
    expect(await walk({ state: 'WORKING' })).toEqual({
      ids: ['t20', 't15', 't10', 't5', 't0'],
      total: 5,
    });
    expect(await walk({ chatId: 'c7' })).toEqual({ ids: ['t7'], total: 1 });
    expect(await walk({ chatId: 'c7', state: 'WORKING' })).toEqual({ ids: [], total: 0 });
  });

  it('a status recorded later is never earlier, though the clock goes back', async () => {
    const { chat, tie, page, tasks, app, at } = await rig();
    await chat('c1', 'running');
    await tie('t1', 'c1');
    await chat('c2', 'running');
    at(5000);
    await tie('t2', 'c2');
    at(2000);
    await chat('c1', 'idle');
    expect(await tasks.refresh(app.id, 't1')).toBe(true);
    const caughtUp = await page({ since: 5000 });
    expect(caughtUp.tasks.map((t) => [t.itemId, t.statusAt])).toEqual([
      ['t2', 5000],
      ['t1', 5000],
    ]);
  });

  it('a new message moves the status time, but is no news of how the task stands', async () => {
    const { account, chat, tie, page, tasks, app, at } = await rig();
    await chat('c1', 'running');
    await tie('t1', 'c1');
    at(2000);
    await account.records.append([message('c1', 1, 'Halfway')]);
    expect(await tasks.refresh(app.id, 't1')).toBe(false);
    expect((await page()).tasks[0]).toMatchObject({ message: 'Halfway', statusAt: 2000 });
    at(3000);
    expect(await tasks.refresh(app.id, 't1')).toBe(false);
    expect((await page()).tasks[0]!.statusAt).toBe(2000);
    await chat('c1', 'idle', { status: 'deleted' });
    await tasks.refresh(app.id, 't1');
    expect((await page()).tasks[0]).toMatchObject({ state: 'CANCELED', message: null });
  });

  it('keeps the result a task ended with, whatever is posted after', async () => {
    const { chat, tie, page, tasks, app, store } = await rig();
    await chat('c1', 'running');
    await tie('t1', 'c1');
    const { post } = store.post('c1', { about: 'Bus game', happened: 'It is built', needs: null });
    await chat('c1', 'idle');
    await tasks.refresh(app.id, 't1');
    expect((await page()).tasks[0]).toMatchObject({ state: 'COMPLETED', result: post });
    store.post('c1', { about: 'Bus game', happened: 'More', needs: 'Pick one' });
    await tasks.refresh(app.id, 't1');
    expect((await page()).tasks[0]!.result).toEqual(post);
  });

  it('tells each watcher of every change in order, and of nothing once it stops', async () => {
    const { account, chat, tie, page, tasks, app } = await rig();
    await chat('c1', 'running');
    await tie('t1', 'c1');
    const { taskId } = (await page()).tasks[0]!;
    const heard: Record<string, unknown[]> = { a: [], b: [], gone: [] };
    const watch = (who: string) =>
      tasks.watch(app.id, taskId, (t) => heard[who]!.push(t && [t.state, t.message]));
    expect((await watch('a'))!.task).toMatchObject({ taskId, state: 'WORKING' });
    await watch('b');
    (await watch('gone'))!.stop();
    expect(await tasks.watch('another-app', taskId, () => undefined)).toBeNull();
    await account.records.append([message('c1', 1, 'Halfway')]);
    await tasks.refresh(app.id, 't1');
    await tasks.refresh(app.id, 't1');
    await chat('c1', 'idle');
    await tasks.refresh(app.id, 't1');
    const all = [
      ['WORKING', 'Halfway'],
      ['COMPLETED', 'Halfway'],
    ];
    expect(heard).toEqual({ a: all, b: all, gone: [] });
  });

  it.each(['untied', 'moved to another chat', 'removed app', 'permission off', 'server stopping'])(
    'a watch ends when its task can no longer be read: %s',
    async (how) => {
      const { chat, tie, page, tasks, app, store } = await rig();
      await chat('c1', 'running');
      await chat('c2', 'running');
      await tie('t1', 'c1');
      await tie('t2', 'c1');
      const ends = { t1: 0, t2: 0 };
      for (const { itemId, taskId } of (await page()).tasks) {
        await tasks.watch(app.id, taskId, (t) => {
          if (t === null) ends[itemId as keyof typeof ends]++;
        });
      }
      if (how === 'untied') await tasks.forget(app.id, 't1', () => store.untie(app.id, 't1'));
      else if (how === 'moved to another chat') await tie('t1', 'c2');
      else if (how === 'removed app')
        await tasks.forget(app.id, null, () => store.removeApp(app.id));
      else if (how === 'permission off') tasks.endWatches(app.id, null);
      else await tasks.stop();
      const one = how === 'untied' || how === 'moved to another chat';
      expect(ends).toEqual({ t1: 1, t2: one ? 0 : 1 });
    },
  );

  it('forgets what an item did in a chat it is no longer tied to', async () => {
    const { chat, tie, page, tasks, app, store } = await rig();
    await chat('c1', 'running');
    await chat('c2', 'running');
    await tie('t1', 'c1');
    await tie('t2', 'c1');
    await tie('t1', 'c2');
    expect((await page({ chatId: 'c1' })).tasks.map((t) => t.itemId)).toEqual(['t2']);
    await tasks.forget(app.id, 't1', () => store.untie(app.id, 't1'));
    await tasks.refresh(app.id, 't1');
    expect((await page()).tasks.map((t) => t.itemId)).toEqual(['t2']);
    await tasks.forget(app.id, null, () => store.removeApp(app.id));
    expect((await page()).total).toBe(0);
  });
});

describe('the statements of app tasks', () => {
  const dir = useTempDir();
  it('each read an index in order, and no whole table', () => {
    const db = migratedDb(dir.file());
    const own = registeredStatements().filter(([name]) => name.startsWith('appTasks'));
    expect(own.length).toBeGreaterThan(10);
    for (const [name, sql] of own) {
      expect(planProblems(db, name, sql)).toEqual([]);
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((s) => String(s.detail));
      expect(
        plan.filter((d) => d.includes('TEMP B-TREE')),
        name,
      ).toEqual([]);
    }
  });
});
