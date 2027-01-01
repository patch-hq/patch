// spec/01 § App items: an app has a chat started for its item on a real host. The item is tied before anything is
// sent, asking twice makes one chat, and Patch is silent about a chat an app started.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppItemView, NotifyEvent } from '@patch/wire';
import { startHarness, until, type E2EHarness, type HarnessOptions } from './harness.js';

let h: E2EHarness;
afterEach(async () => h.close());

async function rig(opts: HarnessOptions = {}) {
  h = await startHarness(opts);
  const person = await h.mintSurface('srf-person');
  const call = async <T = AppItemView>(as: string, method: string, url: string, body?: object) => {
    const res = await h.built.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${as}` },
      ...(body ? { payload: body } : {}),
    });
    return { status: res.statusCode, body: res.json() as T & { error?: string } };
  };
  const powers = { name: 'To do', sendsAsUser: true, startsChats: true };
  const { key } = (await call<{ key: string }>(person, 'POST', '/api/apps', powers)).body;
  const ask = (method: string, path: string, body?: object) =>
    call(key, method, `/api/app/items/${path}`, body);
  const start = (id: string, over: object = {}) =>
    ask('POST', `${id}/start`, {
      title: 'Bus game',
      message: 'Build it',
      host: h.hostId,
      folder: h.folder,
      ...over,
    });
  const reads = (id: string, state: string) =>
    until(async () => (await ask('GET', id)).body.state === state, 10_000, `${id} is ${state}`);
  return {
    ask,
    start,
    reads,
    person,
    call,
  };
}

const inputsOf = (chatId: string) => h.inputsReceived.filter((i) => i.chatId === chatId);

describe('e2e: a connected app starts a chat for its item', () => {
  it('starts one chat however often it is asked, and stops it', async () => {
    const { ask, start, reads } = await rig({ turnDelayMs: 1500 });
    const [a, b] = await Promise.all([
      start('t1', { hidden: true }),
      start('t1', { hidden: true }),
    ]);
    expect([a.status, b.status, a.body.error, b.body.error]).toEqual([
      200,
      200,
      undefined,
      undefined,
    ]);
    expect(a.body.state).toBe('active');
    const { chatId } = a.body;
    expect(b.body.chatId).toBe(chatId);
    expect((await start('t1')).body.chatId).toBe(chatId);
    await until(() => inputsOf(chatId).length > 0, 5000, 'the host has the message');
    expect(new Set(inputsOf(chatId).map((i) => i.localId)).size).toBe(1);
    expect(inputsOf(chatId)[0]!.message).toMatch(
      /^About "Bus game" in To do \(item \w+\):\n\nBuild it$/,
    );
    expect(await h.built.store.roster.get(chatId)).toMatchObject({
      hidden: true,
      name: 'Bus game',
      permissionMode: 'auto',
    });

    await until(
      async () => (await h.built.store.roster.get(chatId))?.chatStatus?.state === 'running',
      5000,
      'the turn runs',
    );
    expect((await ask('POST', 't1/stop')).body.id).toBe('t1');
    await reads('t1', 'done');
    expect((await ask('GET', 't1')).body.ended).toEqual({ how: 'stopped' });

    // A message to a stopped chat sets it going again.
    await ask('POST', 't1/messages', { message: 'Carry on' });
    await until(
      async () => (await h.built.store.roster.get(chatId))?.chatStatus?.state === 'running',
      5000,
      'it runs again',
    );
    await reads('t1', 'active');
    expect((await h.built.store.roster.get(chatId))?.hidden).toBe(true);

    // An item that has a chat by any other way is answered with it.
    await ask('PUT', 't2', { chatId, title: 'Tied by hand' });
    expect((await start('t2')).body.chatId).toBe(chatId);
    expect((await ask('POST', 't2/stop')).status).toBe(200);
    await reads('t2', 'done');
  }, 40_000);

  it('a start its host refuses leaves no item, so it can be asked again put right', async () => {
    const { ask, start } = await rig();
    const refused = await start('t1', { folder: '/no/such/folder' });
    expect(refused).toMatchObject({ status: 400, body: { error: /folder/ } });
    expect((await ask('GET', 't1')).status).toBe(404);
    expect((await start('t1', { host: 'nobody' })).status).toBe(404);
    expect((await start('t1')).status).toBe(200);
  }, 30_000);

  it('refuses a host that is away, and leaves no item', async () => {
    const { ask, start } = await rig({ hostBackoffMs: [900, 900] });
    h.dropHostLink();
    await h.waitHostOffline();
    expect(await start('t1')).toMatchObject({ status: 503, body: { error: /offline/ } });
    expect((await ask('GET', 't1')).status).toBe(404);
    await h.waitHostOnline(8000);
    expect((await start('t1')).status).toBe(200);
  }, 30_000);

  it('a job its computer leaves half way is offline until the computer is back, and a finished one stays done', async () => {
    const { ask, start, reads } = await rig({ turnDelayMs: 4000, hostBackoffMs: [2000, 2000] });
    await start('ended');
    await reads('ended', 'done');
    const { chatId } = (await start('cut')).body;
    await until(() => inputsOf(chatId).length === 1, 5000, 'the host to take the job');
    await reads('cut', 'active');
    h.dropHostLink();
    await h.waitHostOffline();
    await reads('cut', 'offline');
    expect((await ask('GET', 'cut')).body.ended).toBeNull();
    expect((await ask('GET', 'ended')).body.state).toBe('done');
    await h.waitHostOnline(8000);
    await reads('cut', 'active');
    await reads('cut', 'done');
    expect((await ask('GET', 'ended')).body.state).toBe('done');
  }, 40_000);

  it('Patch notifies of nothing in a chat an app started, and of the others as ever', async () => {
    const { start, reads, person, call } = await rig({ turnDelayMs: 100 });
    const delivered: string[] = [];
    vi.spyOn(
      h.built.notificationRouter as unknown as {
        deliver: (channel: string, event: NotifyEvent) => Promise<void>;
      },
      'deliver',
    ).mockImplementation(async (_channel, event) => void delivered.push(event.chatId));
    const quiet = (await start('t1')).body.chatId;
    await reads('t1', 'done');
    const own = { hostId: h.hostId, folder: h.folder, prompt: 'hello' };
    const loud = (await call<{ chatId: string }>(person, 'POST', '/api/chats', own)).body.chatId;
    for (const chatId of [quiet, loud]) {
      h.link.send({ type: 'notify', chatId, message: 'Look' });
    }
    await until(() => delivered.filter((c) => c === loud).length >= 2, 5000, 'the other rings');
    expect(delivered).not.toContain(quiet);
    expect(h.built.notificationLog.snapshot().items.map((n) => n.chatId)).not.toContain(quiet);
  }, 30_000);
});
