// A2A as it is on the wire (spec/01 § Reading chats over A2A): the card, who is let in, and the standard's errors.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import pino from 'pino';
import { registerA2aRoutes } from '../src/a2a/routes.js';
import { CARD_PATH, CHAT_EXTENSION, RPC_PATH } from '../src/a2a/protocol.js';
import { AppItemStore } from '../src/app-items/store.js';
import type { ReadTask } from '../src/app-items/tasks-ops.js';
import { accountFolder } from './helpers/store.js';

/** A server that owes no notification. */
const NO_PUSH = { read: async () => '[]', write: async () => undefined } as never;
const silent = pino({ level: 'silent' });
let publicUrl = '';
const pages = vi.fn();
const watches = vi.fn();
const task = (over: Partial<ReadTask> = {}): ReadTask => ({
  taskId: 'k1',
  appId: 'a',
  itemId: 't1',
  chatId: 'c1',
  round: 1,
  state: 'FAILED',
  ended: 'failed',
  result: null,
  reason: 'No credit',
  offline: false,
  afterTurn: null,
  afterSeq: -1,
  afterAt: 0,
  lastTurn: 'turn-1',
  through: 4,
  said: 3,
  statusAt: Date.UTC(2027, 0, 2),
  message: 'x'.repeat(5000),
  ...over,
});

function rig() {
  const store = new AppItemStore({ dir: accountFolder(), now: () => 1, logger: silent });
  const { app: on, key } = store.addApp({ name: 'To do', usesA2a: true });
  const { key: offKey } = store.addApp({ name: 'Mail' });
  store.tie(on.id, 't1', { chatId: 'c1', title: 'Bus game' });
  const app = Fastify();
  registerA2aRoutes(app, {
    store,
    tasks: { get: async () => null, page: pages, watch: watches, onRecorded: () => undefined },
    push: { db: NO_PUSH, key: () => Buffer.alloc(32), idGenerator: () => 'id' },
    publicUrl: () => publicUrl,
    version: '1.2.3',
    logger: silent,
  });
  const post = async (payload: string, headers: Record<string, string> = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: RPC_PATH,
      payload,
      headers: {
        'content-type': 'application/json',
        'a2a-version': '1.0',
        authorization: `Bearer ${key}`,
        ...headers,
      },
    });
    return { status: res.statusCode, headers: res.headers, body: res.json() };
  };
  const rpc = (method: string, params: object = {}, headers?: Record<string, string>) =>
    post(JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }), headers);
  return { app, on, key, offKey, post, rpc };
}

beforeEach(() => {
  publicUrl = 'https://patch.example/';
  watches.mockReset().mockResolvedValue(null);
  pages.mockReset().mockResolvedValue({ tasks: [], more: false, total: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe('the agent card', () => {
  it('says where, how to sign in, and declares the extension; unchanged, it is not sent again', async () => {
    const { app } = rig();
    const res = await app.inject(CARD_PATH);
    expect(res.json()).toMatchObject({
      version: '1.2.3',
      supportedInterfaces: [
        { url: 'https://patch.example/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      ],
      capabilities: { extensions: [{ uri: CHAT_EXTENSION, required: false }] },
      securitySchemes: { appKey: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
      securityRequirements: [{ schemes: { appKey: { list: [] } } }],
    });
    const again = { url: CARD_PATH, headers: { 'if-none-match': res.headers['etag'] as string } };
    expect((await app.inject(again)).statusCode).toBe(304);
  });

  it('is refused on a server that does not know its own address', async () => {
    publicUrl = '';
    const { app, rpc } = rig();
    expect((await app.inject(CARD_PATH)).statusCode).toBe(503);
    expect((await rpc('GetExtendedAgentCard')).body.error.code).toBe(-32007);
  });

  it('is given to a signed-in app by the standard’s own method, and to nobody else', async () => {
    const { app, rpc } = rig();
    const { capabilities, ...card } = (await app.inject(CARD_PATH)).json();
    expect(capabilities.extendedAgentCard).toBe(true);
    expect((await rpc('GetExtendedAgentCard')).body.result).toEqual({ capabilities, ...card });
    const wrong = await rpc('GetExtendedAgentCard', {}, { authorization: 'Bearer patchapp_no' });
    expect(wrong.status).toBe(401);
  });
});

describe('the JSON-RPC route', () => {
  it('lets in only the key of an app that may use it', async () => {
    const { rpc, offKey } = rig();
    const wrong = await rpc('ListTasks', {}, { authorization: 'Bearer patchapp_no' });
    expect(wrong).toMatchObject({ status: 401, body: { error: { code: -32000 } } });
    expect(wrong.headers['www-authenticate']).toBe('Bearer');
    const off = await rpc('ListTasks', {}, { authorization: `Bearer ${offKey}` });
    expect(off.status).toBe(403);
    expect(off.body.result).toBeUndefined();
    expect(pages).not.toHaveBeenCalled();
  });

  it.each([
    ['SendMessage', -32004, 'UNSUPPORTED_OPERATION'],
    ['SendStreamingMessage', -32004, 'UNSUPPORTED_OPERATION'],
    ['CancelTask', -32004, 'UNSUPPORTED_OPERATION'],
  ])('%s is refused as the standard says', async (method, code, reason) => {
    const { status, body } = await rig().rpc(method);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: 7,
      error: { code, data: [{ reason, domain: 'a2a-protocol.org' }] },
    });
  });

  it('answers a bad request with the standard’s codes', async () => {
    const { rpc, post } = rig();
    const code = async (r: Promise<{ body: { error: { code: number } } }>) =>
      (await r).body.error.code;
    expect(await code(post('{nope'))).toBe(-32700);
    expect(await code(post('{"jsonrpc":"1.0"}'))).toBe(-32600);
    expect(await code(rpc('ListTasks', { pageSize: 101 }))).toBe(-32602);
    expect(await code(rpc('ListTasks', { pageToken: 'made up' }))).toBe(-32602);
    expect(await code(rpc('ListTasks', { statusTimestampAfter: 'yesterday' }))).toBe(-32602);
    expect(await code(rpc('GetTask', { id: 'none' }))).toBe(-32001);
    expect(await code(rpc('tasks/get'))).toBe(-32601);
    expect(await code(rpc('ListTasks', {}, { 'a2a-version': '0.3' }))).toBe(-32009);
  });

  it('reads the filters, and gives a token for the next page that it takes back', async () => {
    const { rpc, on } = rig();
    pages.mockResolvedValue({ tasks: [task({ appId: on.id })], more: true, total: 9 });
    const { body } = await rpc('ListTasks', {
      contextId: 'c1',
      status: 'TASK_STATE_FAILED',
      pageSize: 1,
      statusTimestampAfter: '2027-01-01T00:00:00Z',
    });
    const asked = { appId: on.id, chatId: 'c1', state: 'FAILED', since: Date.UTC(2027, 0, 1) };
    expect(pages).toHaveBeenLastCalledWith({ ...asked, after: null, limit: 1 });
    expect(body.result).toMatchObject({ pageSize: 1, totalSize: 9 });
    const [shown] = body.result.tasks;
    expect(shown).not.toHaveProperty('artifacts');
    expect(shown.status).toMatchObject({
      state: 'TASK_STATE_FAILED',
      timestamp: '2027-01-02T00:00:00.000Z',
      message: { role: 'ROLE_AGENT', contextId: 'c1', taskId: 'k1' },
    });
    expect(shown.status.message.parts[0].text).toHaveLength(4001);
    expect(shown.metadata[CHAT_EXTENSION]).toEqual({
      itemId: 't1',
      title: 'Bus game',
      url: 'https://patch.example/app/chats/c1',
      offline: false,
      ended: 'failed',
      reason: 'No credit',
    });
    // A client made from the standard's own definition sends its empty fields too.
    await rpc('ListTasks', {
      pageToken: body.result.nextPageToken,
      contextId: '',
      status: 'TASK_STATE_UNSPECIFIED',
    });
    expect(pages.mock.lastCall![0]).toMatchObject({
      chatId: undefined,
      state: undefined,
      after: { at: Date.UTC(2027, 0, 2), taskId: 'k1' },
      limit: 50,
    });
  });

  it('streams a task and then what changes, with the result ahead of the end', async () => {
    const { app, on, key } = rig();
    const now = { appId: on.id, state: 'WORKING', ended: null, message: 'Starting' } as const;
    const result = { id: 'p1', at: 1, about: 'Bus game', happened: 'It is built', needs: null };
    const stop = vi.fn();
    watches.mockImplementation(async (_app, _id, tell) => {
      setImmediate(() => {
        tell(task({ ...now, message: 'Halfway' }));
        tell(task({ ...now, state: 'COMPLETED', ended: 'finished', result }));
      });
      return { task: task(now), stop };
    });
    const res = await app.inject({
      method: 'POST',
      url: RPC_PATH,
      payload: { jsonrpc: '2.0', id: 's', method: 'SubscribeToTask', params: { id: 'k1' } },
      headers: { 'a2a-version': '1.0', authorization: `Bearer ${key}` },
    });
    expect(res.headers['content-type']).toBe('text/event-stream');
    const events = res.body
      .split('\n\n')
      .filter((e) => e.startsWith('data: '))
      .map((e) => JSON.parse(e.slice(6)));
    const about = { taskId: 'k1', contextId: 'c1' };
    expect(events).toMatchObject([
      { jsonrpc: '2.0', id: 's', result: { task: { id: 'k1', artifacts: [] } } },
      { result: { statusUpdate: { ...about, status: { state: 'TASK_STATE_WORKING' } } } },
      { result: { artifactUpdate: { ...about, artifact: { artifactId: 'p1' }, lastChunk: true } } },
      { result: { statusUpdate: { ...about, status: { state: 'TASK_STATE_COMPLETED' } } } },
    ]);
    expect(events).toHaveLength(4);
    expect(stop).toHaveBeenCalled();
  });

  it('refuses a stream for a task that is not there or has ended, as plain JSON-RPC', async () => {
    const { rpc } = rig();
    const stop = vi.fn();
    const missing = await rpc('SubscribeToTask', { id: 'none' });
    expect(missing.body.error.code).toBe(-32001);
    watches.mockResolvedValue({ task: task(), stop });
    const ended = await rpc('SubscribeToTask', { id: 'k1' });
    expect(ended.body.error.code).toBe(-32004);
    expect(ended.headers['content-type']).toMatch('application/json');
    expect(stop).toHaveBeenCalled();
  });

  it('gives the result as an artifact when asked, and none for work that has none', async () => {
    const { rpc, on } = rig();
    const result = { id: 'p1', at: 1, about: 'Bus game', happened: 'It is built', needs: null };
    const link = 'https://example.com/game';
    const done = { appId: on.id, state: 'COMPLETED', ended: 'finished' } as const;
    const tasks = [
      task({ ...done, result: { ...result, context: 'In blue', link } }),
      task({ ...done, result }),
      task({ ...done, ended: 'stopped' }),
    ];
    pages.mockResolvedValue({ tasks, more: false, total: 3 });
    const { body } = await rpc('ListTasks', { includeArtifacts: true });
    const text = (words: string) => ({ text: words, mediaType: 'text/markdown' });
    expect(body.result.tasks.map((t: { artifacts: unknown }) => t.artifacts)).toEqual([
      [
        {
          artifactId: 'p1',
          name: 'Bus game',
          parts: [text('It is built'), text('In blue'), { url: link }],
        },
      ],
      [{ artifactId: 'p1', name: 'Bus game', parts: [text('It is built')] }],
      [],
    ]);
  });

  it('says in the status message that the computer is offline, ahead of what the agent said', async () => {
    const { rpc, on } = rig();
    const away = { appId: on.id, state: 'WORKING', ended: null, offline: true } as const;
    const tasks = [
      task({ ...away, message: 'Halfway' }),
      task({ ...away, said: null, message: null }),
    ];
    pages.mockResolvedValue({ tasks, more: false, total: 2 });
    const { body } = await rpc('ListTasks');
    const said = body.result.tasks.map(
      (t: { status: { message: { parts: { text: string }[] } } }) =>
        t.status.message.parts.map((p) => p.text),
    );
    expect(said).toEqual([
      [expect.stringContaining('computer is offline'), 'Halfway'],
      [expect.stringContaining('computer is offline')],
    ]);
  });
});
