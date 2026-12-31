// App items end to end (spec/01 § App items): a real server and host, an app
// that is only an HTTP server and a key, and a chat whose agent posts back.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AppItemView, AppOptions } from '@patch/wire';
import { RealStack, sleep, until } from './harness.js';

const stack = new RealStack({ name: 'appitems' });
const told: string[] = [];
const app = createServer((req, res) => {
  let body = '';
  req.on('data', (d: Buffer) => (body += d.toString()));
  req.on('end', () => {
    told.push(...(JSON.parse(body) as { items: string[] }).items);
    res.writeHead(204).end();
  });
});
let key = '';

const call = async (method: string, path: string, body?: object): Promise<AppItemView> => {
  const r = await fetch(`${stack.serverHttp}/api/app/items/${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  expect(r.status).toBe(200);
  return (await r.json()) as AppItemView;
};
const reads = (id: string, state: AppItemView['state']): Promise<unknown> =>
  until(`${id} to be ${state}`, 30_000, async () => (await call('GET', id)).state === state);

beforeAll(async () => {
  await stack.start();
  await stack.setSetting({ timezone: 'Europe/London' });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const updateUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}/`;
  const made = await stack.api<{ key: string }>('POST', '/api/apps', {
    name: 'To do',
    updateUrl,
    sendsAsUser: true,
    startsChats: true,
  });
  key = made.body.key;
}, 180_000);
afterAll(async () => {
  app.close();
  await stack.stop();
});

it('a message reaches the agent, its post reaches the app, and activity follows the chat', async () => {
  const chatId = await stack.spawnChat();
  await call('PUT', 't1', { chatId, title: 'Bus game' });
  expect((await call('GET', 't1')).state).toBe('done');

  await call('POST', 't1/messages', { message: '[hold:work] Build it', byUser: true });
  await reads('t1', 'active');
  const got = await until('the agent to read it', 30_000, () =>
    stack.received().find((r) => r.text.includes('Build it')),
  );
  expect(got.text).toContain('About "Bus game" in To do (item ');
  expect(got.text).not.toContain('An automatic message');

  const post = { about: 'The bus game', happened: 'It is built.', needs: 'Try it.' };
  const refused = await stack.hostControl(chatId, 'POST', '/internal/app-post', {
    about: 'x',
    needs: 'y',
  });
  expect(refused.status).toBe(400);
  expect((await stack.hostControl(chatId, 'POST', '/internal/app-post', post)).status).toBe(200);
  expect((await call('GET', 't1')).posts).toMatchObject([post]);

  // The question stands when the agent stops, and the person's answer ends it.
  told.length = 0;
  stack.release('work');
  await reads('t1', 'pending');
  await call('POST', 't1/messages', { message: '[hold:more] Looks good', byUser: true });
  expect((await call('GET', 't1')).state).toBe('active');
  await until('the agent to read the answer', 30_000, () =>
    stack.received().find((r) => r.text.includes('Looks good')),
  );
  expect((await call('GET', 't1')).state).toBe('active');
  stack.release('more');
  await reads('t1', 'done');
  await until('the app to be told', 30_000, () => told.includes('t1'));

  // Finished work is still finished while the computer comes back after a server restart.
  told.length = 0;
  await stack.restartServerHard();
  const seen = new Set<string>();
  await until('the app to be told after the restart', 30_000, () => told.includes('t1'));
  for (let i = 0; i < 100; i++) {
    seen.add((await call('GET', 't1')).state);
    await sleep(100);
  }
  expect([...seen]).toEqual(['done']);

  await call('POST', 't1/messages', { message: 'A comment came in' });
  const auto = await until('the agent to read it', 30_000, () =>
    stack.received().find((r) => r.text.includes('A comment came in')),
  );
  expect(auto.text).toContain('An automatic message');

  // Asleep until something wakes it is active, and still is after a server restart.
  const slept = await stack.hostControl(chatId, 'POST', '/internal/wake', {
    in: '1h',
    message: 'look again',
  });
  expect(slept).toMatchObject({ status: 200, body: { ok: true } });
  await reads('t1', 'active');
  told.length = 0;
  await stack.restartServerHard();
  await reads('t1', 'active');
  expect((await call('GET', 't1')).posts).toHaveLength(1);
  await until('the app to be told after the restart', 30_000, () => told.includes('t1'));
}, 180_000);

it("a job ties its chat to the app's item, so the chat can post while the app is away", async () => {
  const made = await stack.api<{ id: string }>('POST', '/api/jobs', {
    name: 'To do queue',
    trigger: { type: 'cron', expression: '0 5 1 1 *', timezone: 'Europe/London' },
    action: {
      type: 'continue',
      hostId: stack.hostId,
      folder: stack.folder,
      prompt: '[hold:job] Build t9',
      key: 't9',
      appItem: { app: 'To do', id: 't9', title: 'Fix the gate' },
    },
  });
  expect(made.status).toBeLessThan(300);
  const chatId = `jobchat-${made.body.id}-t9`;
  await stack.api('POST', `/api/jobs/${made.body.id}/run`);
  await until('the agent to start', 30_000, () =>
    stack.received().find((r) => r.text.includes('Build t9')),
  );
  // Nothing has asked for the item, and the agent was not told of it.
  const post = { about: 'The gate', happened: 'Two ways to do it.', needs: 'Which one?' };
  expect((await stack.hostControl(chatId, 'POST', '/internal/app-post', post)).status).toBe(200);
  const item = await call('GET', 't9');
  expect(item).toMatchObject({ chatId, title: 'Fix the gate', state: 'pending', posts: [post] });
  stack.release('job');
}, 90_000);

it('an app has a chat started, answers its decisions one at a time, and stops it', async () => {
  const ask = {
    title: 'The shed',
    message: '[hold:shed] Plan the shed',
    host: stack.hostId,
    folder: stack.folder,
    hidden: true,
  };
  const headers = { authorization: `Bearer ${key}` };
  const offered = await fetch(`${stack.serverHttp}/api/app/options`, { headers });
  expect(((await offered.json()) as AppOptions).hosts).toMatchObject([
    { id: stack.hostId, online: true },
  ]);
  const { chatId } = await call('POST', 's1/start', ask);
  await until('the agent to read it', 30_000, () =>
    stack.received().find((r) => r.text.includes('Plan the shed')),
  );
  // Asked again after a restart it is the same chat, and the agent is not told twice.
  await stack.restartServerHard();
  expect((await call('POST', 's1/start', ask)).chatId).toBe(chatId);
  const chat = await stack.api<{ hidden: boolean }>('GET', `/api/chats/${chatId}`);
  expect(chat.body.hidden).toBe(true);

  const post = {
    about: 'The shed',
    happened: 'Two things are open.',
    decisions: [{ question: 'Which wood?', options: ['Oak', 'Pine'] }, { question: 'Which roof?' }],
  };
  // The host links up again on its own time after the restart.
  await until('the post to be kept', 30_000, async () => {
    const { status } = await stack.hostControl(chatId, 'POST', '/internal/app-post', post);
    return status === 200;
  });
  expect(await call('GET', 's1')).toMatchObject({ state: 'pending', posts: [post] });

  const postId = (await call('GET', 's1')).posts[0]!.id;
  const answer = (id: string, decisionId: string, text: string) =>
    call('POST', 's1/answers', { postId, id, answers: [{ decisionId, text }] });
  expect((await answer('a1', 'd1', 'Oak, unless it is dear')).state).toBe('pending');
  await answer('a2', 'd2', 'Tin [hold:roof]');
  stack.release('shed');
  const got = await until('the agent to read the answers', 30_000, () =>
    stack.received().find((r) => r.text.includes('Tin')),
  );
  expect(got.text).toContain('Which wood?\nOak, unless it is dear\n\nWhich roof?\nTin');

  told.length = 0;
  expect((await call('POST', 's1/stop')).chatId).toBe(chatId);
  await reads('s1', 'done');
  expect((await call('GET', 's1')).ended?.how).toBe('stopped');
  await until('the app to be told', 30_000, () => told.includes('s1'));
  expect(stack.received().filter((r) => r.text.includes('Plan the shed'))).toHaveLength(1);
}, 120_000);
