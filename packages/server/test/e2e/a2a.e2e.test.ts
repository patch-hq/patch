// spec/01 § Reading chats over A2A: the official A2A kit, given only an address and a key, reads a connected app's
// chats from a real server with a real host.

import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import {
  GetTaskRequest,
  DeleteTaskPushNotificationConfigRequest,
  GetTaskPushNotificationConfigRequest,
  ListTaskPushNotificationConfigsRequest,
  ListTasksRequest,
  SubscribeToTaskRequest,
  TaskPushNotificationConfig,
  TaskState,
  type Task,
} from '@a2a-js/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppItemView } from '@patch/wire';
import { CHAT_EXTENSION } from '../../src/a2a/protocol.js';
import { startHarness, until, type E2EHarness, type HarnessOptions } from './harness.js';

let h: E2EHarness;
afterEach(async () => {
  vi.unstubAllEnvs();
  await h.close();
});

async function rig(opts: HarnessOptions = {}) {
  h = await startHarness(opts);
  vi.stubEnv('PATCH_PUBLIC_URL', h.httpBase);
  const person = await h.mintSurface('srf-person');
  const call = async <T>(as: string, method: string, path: string, body?: object): Promise<T> => {
    const res = await fetch(`${h.httpBase}${path}`, {
      method,
      headers: { authorization: `Bearer ${as}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(res.status, `${method} ${path}`).toBe(200);
    return (await res.json()) as T;
  };
  const connect = async (name: string, usesA2a: boolean) => {
    const powers = { name, startsChats: true, ...(usesA2a ? { usesA2a } : {}) };
    const made = await call<{ app: { id: string }; key: string }>(
      person,
      'POST',
      '/api/apps',
      powers,
    );
    const item = <T = AppItemView>(method: string, path: string, body?: object) =>
      call<T>(made.key, method, `/api/app/items/${path}`, body);
    return {
      id: made.app.id,
      key: made.key,
      item,
      start: (id: string, title: string) =>
        item('POST', `${id}/start`, { title, message: title, host: h.hostId, folder: h.folder }),
    };
  };
  /** What any A2A client knows: an address and a key. */
  const client = (key: string) => {
    const signed: typeof fetch = (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${key}`);
      return fetch(input, { ...init, headers });
    };
    const transports = [new JsonRpcTransportFactory({ fetchImpl: signed })];
    return new ClientFactory({ transports }).createFromUrl(h.httpBase);
  };
  return { person, call, connect, client };
}

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof rig>>['client']>>;
const list = async (client: Client, over: object = {}): Promise<Task[]> =>
  (await client.listTasks(ListTasksRequest.fromJSON(over))).tasks;
const get = (client: Client, id: string): Promise<Task> =>
  client.getTask(GetTaskRequest.fromJSON({ id }));
const about = (task: Task) => task.metadata![CHAT_EXTENSION] as Record<string, unknown>;
const words = (task: Task) =>
  task.status!.message?.parts.map((p) => (p.content as { value: string }).value).join('');
const reaches = (client: Client, itemId: string, state: TaskState) =>
  until(
    async () =>
      (await list(client)).find((t) => about(t)['itemId'] === itemId)?.status?.state === state,
    10_000,
    `${itemId} is ${TaskState[state]}`,
  );

describe('e2e: the official A2A kit reads a connected app', () => {
  it('lists its chats and reads one, each round of work a task of its own', async () => {
    const { person, call, connect, client } = await rig({ turnDelayMs: 600 });
    const app = await connect('To do', true);
    const a2a = await client(app.key);
    const { chatId } = await app.start('t1', 'Bus game');
    await reaches(a2a, 't1', TaskState.TASK_STATE_WORKING);
    const [working] = await list(a2a);
    expect(working).toMatchObject({ contextId: chatId });
    expect(about(working!)).toEqual({
      itemId: 't1',
      title: 'Bus game',
      url: `${h.httpBase}/app/chats/${chatId}`,
      offline: false,
    });

    await reaches(a2a, 't1', TaskState.TASK_STATE_COMPLETED);
    const first = await get(a2a, working!.id);
    expect(about(first)).toMatchObject({ ended: 'stopped' });
    expect(words(first)).toBe((await app.item('GET', 't1')).lastMessage!.text);

    // More work in the chat is another task in the same conversation, and the first stays as it was.
    await app.item('POST', 't1/messages', { message: 'Make it blue' });
    await reaches(a2a, 't1', TaskState.TASK_STATE_WORKING);
    const [second, ...rest] = await list(a2a, { contextId: chatId });
    expect(second!.id).not.toBe(first.id);
    expect(rest).toEqual([first]);
    const since = second!.status!.timestamp;
    await app.item('POST', 't1/stop');
    await reaches(a2a, 't1', TaskState.TASK_STATE_CANCELED);
    expect((await list(a2a, { statusTimestampAfter: since })).map((t) => t.id)).toEqual([
      second!.id,
    ]);
    expect(await list(a2a, { status: TaskState.TASK_STATE_COMPLETED })).toEqual([first]);

    // Work that ends with a result has it as its artifact; the first round came to rest without one.
    expect(first.artifacts).toEqual([]);
    await app.item('POST', 't1/messages', { message: 'Make it red' });
    await reaches(a2a, 't1', TaskState.TASK_STATE_WORKING);
    const posted = { chatId, about: 'Bus game', happened: 'It is red', needs: null };
    await call(person, 'POST', '/api/app-items/post', posted);
    await reaches(a2a, 't1', TaskState.TASK_STATE_COMPLETED);
    const [third] = await list(a2a, { includeArtifacts: true });
    expect(third!.artifacts).toMatchObject([
      { name: 'Bus game', parts: [{ content: { $case: 'text', value: 'It is red' } }] },
    ]);
  }, 40_000);

  it('follows a task live to its end, for each who asks', async () => {
    const { person, call, connect, client } = await rig({ turnDelayMs: 2500 });
    const app = await connect('To do', true);
    const a2a = await client(app.key);
    const { chatId } = await app.start('t1', 'Bus game');
    await reaches(a2a, 't1', TaskState.TASK_STATE_WORKING);
    const [{ id } = { id: '' }] = await list(a2a);
    const follow = async () => {
      const seen: string[] = [];
      for await (const { payload } of a2a.resubscribeTask(
        SubscribeToTaskRequest.fromJSON({ id }),
      )) {
        if (payload?.$case === 'statusUpdate') {
          seen.push(TaskState[payload.value.status!.state]!);
        } else seen.push(payload!.$case);
      }
      return seen;
    };
    const both = Promise.all([follow(), follow()]);
    const posted = { chatId, about: 'Bus game', happened: 'It is built', needs: null };
    await call(person, 'POST', '/api/app-items/post', posted);
    const [one, two] = await both;
    expect(one![0]).toBe('task');
    expect(one!.slice(-2)).toEqual(['artifactUpdate', 'TASK_STATE_COMPLETED']);
    expect(two!.slice(-2)).toEqual(one!.slice(-2));
    await expect(follow()).rejects.toThrow(/has ended/);
  }, 40_000);

  it('tells an address of its own how a task moves on, until it is dropped', async () => {
    const told: { auth: string; state: string }[] = [];
    const { connect, client } = await rig({
      turnDelayMs: 1500,
      a2aPushFetch: async (_url, init) => {
        const { task } = JSON.parse(init!.body as string);
        const { authorization } = init!.headers as Record<string, string>;
        told.push({ auth: authorization!, state: task.status.state });
        return new Response(null, { status: 200 });
      },
    });
    const app = await connect('To do', true);
    const a2a = await client(app.key);
    await app.start('t1', 'Bus game');
    await reaches(a2a, 't1', TaskState.TASK_STATE_WORKING);
    const taskId = (await list(a2a))[0]!.id;
    const authentication = { scheme: 'Bearer', credentials: 'sesame' };
    const made = await a2a.createTaskPushNotificationConfig(
      TaskPushNotificationConfig.fromJSON({ taskId, url: 'https://app.example/', authentication }),
    );
    expect(made).toMatchObject({ taskId, url: 'https://app.example/', authentication });
    const one = { taskId, id: made.id };
    const read = () =>
      a2a.getTaskPushNotificationConfig(GetTaskPushNotificationConfigRequest.fromJSON(one));
    expect(await read()).toEqual(made);
    await until(
      () => told.at(-1)?.state === 'TASK_STATE_COMPLETED',
      10_000,
      'the address to hear the task ended',
    );
    expect(new Set(told.map((t) => t.auth))).toEqual(new Set(['Bearer sesame']));
    await a2a.deleteTaskPushNotificationConfig(
      DeleteTaskPushNotificationConfigRequest.fromJSON(one),
    );
    await expect(read()).rejects.toThrow(/No such notification config/);
    const rest = ListTaskPushNotificationConfigsRequest.fromJSON({ taskId });
    expect((await a2a.listTaskPushNotificationConfig(rest)).configs).toEqual([]);
  }, 40_000);

  it('gives nothing without the permission or the right key, and never another app’s chats', async () => {
    const { person, call, connect, client } = await rig();
    const app = await connect('To do', false);
    await app.start('t1', 'Bus game');
    const a2a = await client(app.key);
    await expect(list(a2a)).rejects.toThrow(/may not read its chats/);
    await expect(list(await client('patchapp_wrong'))).rejects.toThrow(/Not the key/);

    // Turned on for an app already connected: the same key, and the items it had.
    await call(person, 'PATCH', `/api/apps/${app.id}`, { usesA2a: true });
    await reaches(a2a, 't1', TaskState.TASK_STATE_COMPLETED);
    const [task] = await list(a2a);

    const other = await client((await connect('Mail', true)).key);
    expect(await list(other)).toEqual([]);
    expect(await list(other, { contextId: task!.contextId })).toEqual([]);
    await expect(get(other, task!.id)).rejects.toThrow(/No such task/);

    await call(person, 'PATCH', `/api/apps/${app.id}`, { usesA2a: false });
    await expect(list(a2a)).rejects.toThrow(/may not read its chats/);
  }, 40_000);

  it('says when the chat’s computer is offline, and carries the same task on after', async () => {
    const { connect, client } = await rig({ turnDelayMs: 4000, hostBackoffMs: [2000, 2000] });
    const app = await connect('To do', true);
    const a2a = await client(app.key);
    const { chatId } = await app.start('cut', 'Long job');
    await until(
      () => h.inputsReceived.some((i) => i.chatId === chatId),
      5000,
      'the host to take the job',
    );
    await reaches(a2a, 'cut', TaskState.TASK_STATE_WORKING);
    const [before] = await list(a2a);
    h.dropHostLink();
    await until(
      async () => about((await list(a2a))[0]!)['offline'] === true,
      8000,
      'it is offline',
    );
    expect(words((await list(a2a))[0]!)).toContain('computer is offline');
    await h.waitHostOnline(8000);
    await reaches(a2a, 'cut', TaskState.TASK_STATE_COMPLETED);
    const [after, ...none] = await list(a2a);
    expect(none).toEqual([]);
    expect(after!.id).toBe(before!.id);
    expect(about(after!)).toMatchObject({ offline: false, ended: 'stopped' });
  }, 40_000);
});
