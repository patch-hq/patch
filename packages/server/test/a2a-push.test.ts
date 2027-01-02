// Push notifications of A2A (spec/01 § Reading chats over A2A): what an address is told, and that nothing owed is lost.

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { PushNotices } from '../src/a2a/push.js';
import { A2A_PUSH } from '../src/a2a/push-ops.js';
import { AppItemStore } from '../src/app-items/store.js';
import { AppTasks } from '../src/app-items/tasks.js';
import { accountFolder, message, row as chatRow, testStore } from './helpers/store.js';

const silent = pino({ level: 'silent' });
const KEY = Buffer.alloc(32, 7);
const URL_A = 'https://app.example/hook';
type Post = { url: string; headers: Record<string, string>; task: { id: string; state: string } };

async function rig({ retryMs = [1, 1] }: { retryMs?: number[] } = {}) {
  const dir = accountFolder();
  const account = await testStore(dir);
  const store = new AppItemStore({ dir, now: () => 1, logger: silent });
  let ids = 0;
  const idGenerator = () => `id-${++ids}`;
  const tasks = new AppTasks({
    db: account.db,
    store,
    roster: account.roster,
    records: account.records,
    subscriptions: { ofChat: () => [] },
    idGenerator,
    now: () => 1000,
    logger: silent,
  });
  const posts: Post[] = [];
  const answer = vi.fn(async () => new Response(null, { status: 204 }));
  const notices = () =>
    new PushNotices({
      db: account.db,
      store,
      tasks,
      key: () => KEY,
      shown: (t) => ({ id: t.taskId, state: t.state }),
      idGenerator,
      logger: silent,
      retryMs,
      fetch: async (url, init) => {
        const headers = init!.headers as Record<string, string>;
        posts.push({ url: String(url), headers, ...JSON.parse(init!.body as string) });
        return answer();
      },
    });
  const push = notices();
  let listening: PushNotices | null = push;
  tasks.onRecorded((appId, taskId) => void listening?.changed(appId, taskId));
  const { app } = store.addApp({ name: 'To do', usesA2a: true });
  const chat = (chatId: string, state: string) =>
    account.roster.upsert({
      ...chatRow(chatId),
      status: 'active',
      branches: [],
      activeBranchId: 'b0',
      chatStatus: { state, since: 1 },
    } as never);
  const moves = async (state: string) => {
    await chat('c1', state);
    await tasks.refresh(app.id, 't1');
  };
  await chat('c1', 'running');
  store.tie(app.id, 't1', { chatId: 'c1', title: 't1' });
  await tasks.refresh(app.id, 't1');
  const page = await tasks.page({ appId: app.id, since: 0, after: null, limit: 1 });
  const { taskId } = page.tasks[0]!;
  const states = () => posts.map((p) => p.task.state);
  const hear = (to: PushNotices | null) => void (listening = to);
  return { account, store, tasks, app, push, notices, hear, posts, states, answer, moves, taskId };
}

describe('PushNotices', () => {
  it('tells each address how the task stands, signed in as it asked', async () => {
    const { push, app, taskId, moves, posts } = await rig();
    const authentication = { scheme: 'Bearer', credentials: 'sesame' };
    await push.create(app.id, { taskId, url: URL_A, token: 'tok', authentication });
    await push.create(app.id, { taskId, url: 'https://other.example/' });
    await moves('idle');
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    const [a, b] = posts.sort((x, y) => x.url.localeCompare(y.url));
    expect(a).toMatchObject({
      url: URL_A,
      headers: {
        'content-type': 'application/a2a+json',
        authorization: 'Bearer sesame',
        'x-a2a-notification-token': 'tok',
      },
      task: { id: taskId, state: 'COMPLETED' },
    });
    expect(b!.headers).toEqual({ 'content-type': 'application/a2a+json' });
  });

  it('keeps, lists and drops configs, for the app whose task it is alone', async () => {
    const { push, app, taskId, moves, posts, store } = await rig();
    const made = await push.create(app.id, { taskId, url: URL_A });
    const named = await push.create(app.id, { taskId, id: 'mine', url: URL_A });
    await push.create(app.id, { taskId, id: 'mine', url: 'https://moved.example/' });
    expect(await push.get(app.id, taskId, made.id)).toEqual(made);
    expect((await push.list(app.id, taskId)).map((c) => c.url)).toEqual([
      URL_A,
      'https://moved.example/',
    ]);
    const { app: other } = store.addApp({ name: 'Mail', usesA2a: true });
    const none = { reason: 'TASK_NOT_FOUND' };
    await expect(push.get(other.id, taskId, made.id)).rejects.toMatchObject(none);
    await expect(push.list(other.id, taskId)).rejects.toMatchObject(none);
    await expect(push.create(other.id, { taskId, url: URL_A })).rejects.toMatchObject(none);
    await expect(push.drop(other.id, taskId, made.id)).rejects.toMatchObject(none);
    for (const id of [made.id, named.id, made.id]) await push.drop(app.id, taskId, id);
    await expect(push.get(app.id, taskId, made.id)).rejects.toMatchObject(none);
    await moves('idle');
    await new Promise((done) => setTimeout(done, 50));
    expect(posts).toEqual([]);
  });

  it('takes ten configs for a task and no more', async () => {
    const { push, app, taskId } = await rig();
    for (let i = 0; i < 10; i++) await push.create(app.id, { taskId, id: `c${i}`, url: URL_A });
    await expect(push.create(app.id, { taskId, url: URL_A })).rejects.toThrow(/at most 10/);
    await push.create(app.id, { taskId, id: 'c3', url: URL_A });
  });

  it('tries again when it is not taken, and then says how the task stands by then', async () => {
    const { push, app, taskId, moves, states, answer, account, tasks } = await rig();
    await push.create(app.id, { taskId, url: URL_A });
    let release = (_: Response): void => undefined;
    answer.mockImplementationOnce(() => new Promise((done) => (release = done)));
    await account.records.append([message('c1', 1, 'Halfway')]);
    await tasks.refresh(app.id, 't1');
    await vi.waitFor(() => expect(states()).toEqual(['WORKING']));
    await moves('idle');
    release(new Response(null, { status: 500 }));
    await vi.waitFor(() => expect(states()).toEqual(['WORKING', 'COMPLETED']));
  });

  it('a change while one is being sent is sent after it, never beside it', async () => {
    const { push, app, taskId, moves, states, answer, account, tasks } = await rig();
    await push.create(app.id, { taskId, url: URL_A });
    let release = (_: Response): void => undefined;
    answer.mockImplementationOnce(() => new Promise((done) => (release = done)));
    await account.records.append([message('c1', 1, 'Halfway')]);
    await tasks.refresh(app.id, 't1');
    await vi.waitFor(() => expect(states()).toHaveLength(1));
    await moves('idle');
    await new Promise((done) => setTimeout(done, 50));
    expect(states()).toEqual(['WORKING']);
    release(new Response(null, { status: 200 }));
    await vi.waitFor(() => expect(states()).toEqual(['WORKING', 'COMPLETED']));
  });

  it('tells after a restart what it had not, and nothing twice', async () => {
    const { account, push, notices, hear, app, taskId, moves, states } = await rig();
    await push.create(app.id, { taskId, url: URL_A });
    hear(null);
    push.stop();
    await moves('idle');
    expect(states()).toEqual([]);
    await notices().start();
    await vi.waitFor(() => expect(states()).toEqual(['COMPLETED']));
    const owed = () => account.db.read(A2A_PUSH.owed, null);
    await vi.waitFor(async () => expect(await owed()).toBe('[]'));
    await notices().start();
    await new Promise((done) => setTimeout(done, 50));
    expect(states()).toEqual(['COMPLETED']);
  });

  it('tells nothing to an app that may no longer read, or for an item it gave up', async () => {
    const { push, app, taskId, moves, posts, store, tasks } = await rig();
    await push.create(app.id, { taskId, url: URL_A });
    store.changeApp(app.id, { usesA2a: false });
    await moves('waiting_for_user');
    await new Promise((done) => setTimeout(done, 50));
    expect(posts).toEqual([]);
    await tasks.forget(app.id, 't1', () => store.untie(app.id, 't1'));
    await expect(push.get(app.id, taskId, 'any')).rejects.toMatchObject({
      reason: 'TASK_NOT_FOUND',
    });
  });

  it('keeps no address or credential in clear', async () => {
    const { push, app, taskId, account } = await rig();
    const authentication = { scheme: 'Bearer', credentials: 'sesame' };
    await push.create(app.id, { taskId, url: URL_A, authentication });
    const kept = await account.db.read(A2A_PUSH.ofTask, { appId: app.id, taskId, n: 10 });
    expect(kept).toContain('sealed');
    expect(kept).not.toMatch(/sesame|app\.example/);
  });
});
