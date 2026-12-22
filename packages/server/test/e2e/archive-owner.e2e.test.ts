// A person's archive is the server's to show at once, and a host that has not applied it yet cannot undo it
// (spec/04 § Lifecycle). Real server and real host over the real link.

import { describe, it, expect, afterEach } from 'vitest';
import { startHarness, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

describe('e2e: archive while the host is away', () => {
  it('stays archived when the host returns, and the host then applies it', async () => {
    h = await startHarness();
    const harness = h;
    const jwt = await h.mintSurface('srf-archive');
    const auth = { authorization: `Bearer ${jwt}` };
    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: auth,
      payload: { hostId: h.hostId, folder: h.folder, prompt: 'hello' },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    await until(
      () => harness.daemon.chatState.get(chatId) !== undefined,
      5000,
      'host has the chat',
    );
    await until(
      async () => (await harness.built.chatState.open(chatId)) !== undefined,
      5000,
      'server has the chat',
    );

    h.dropHostLink();
    await h.waitHostOffline();
    const res = await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/archive`,
      headers: auth,
      payload: { archived: true },
    });
    expect(res.statusCode).toBe(200);
    await h.built.chatState.settled();
    expect((await h.built.chatState.open(chatId))?.status).toBe('archived');

    await h.waitHostOnline();
    await until(
      () => harness.daemon.chatState.get(chatId)?.status === 'archived',
      10_000,
      'host applied the archive',
    );
    await h.built.chatState.settled();
    expect((await h.built.chatState.open(chatId))?.status).toBe('archived');
  });

  it('an archive then a delete made while the host is away ends deleted on the server and the host', async () => {
    h = await startHarness();
    const harness = h;
    const jwt = await h.mintSurface('srf-delete');
    const auth = { authorization: `Bearer ${jwt}` };
    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: auth,
      payload: { hostId: h.hostId, folder: h.folder, prompt: 'hello' },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    await until(
      () => harness.daemon.chatState.get(chatId) !== undefined,
      5000,
      'host has the chat',
    );
    await until(
      async () => (await harness.built.chatState.open(chatId)) !== undefined,
      5000,
      'server has the chat',
    );

    h.dropHostLink();
    await h.waitHostOffline();
    await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/archive`,
      headers: auth,
      payload: { archived: true },
    });
    await h.built.app.inject({ method: 'DELETE', url: `/api/chats/${chatId}`, headers: auth });
    await h.built.chatState.settled();
    expect((await h.built.chatState.open(chatId))?.status).toBe('deleted');

    await h.waitHostOnline();
    await until(
      () => harness.daemon.chatState.get(chatId)?.status === 'deleted',
      10_000,
      'host applied the delete',
    );
    await h.built.chatState.settled();
    expect((await h.built.chatState.open(chatId))?.status).toBe('deleted');
  }, 30_000);

  it.each([
    [
      'archive',
      (id: string) => ({
        method: 'POST' as const,
        url: `/api/chats/${id}/archive`,
        payload: { archived: true },
      }),
    ],
    ['delete', (id: string) => ({ method: 'DELETE' as const, url: `/api/chats/${id}` })],
  ])('%s drops what the server holds for a chat whose host is away', async (_name, request) => {
    h = await startHarness();
    const harness = h;
    const jwt = await h.mintSurface('srf-drop');
    const auth = { authorization: `Bearer ${jwt}` };
    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: auth,
      payload: { hostId: h.hostId, folder: h.folder, prompt: 'hello' },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    await until(
      () => harness.daemon.chatState.get(chatId) !== undefined,
      5000,
      'host has the chat',
    );
    await until(
      async () => (await harness.built.chatState.open(chatId)) !== undefined,
      5000,
      'server has the chat',
    );
    const client = await h.connectSurface('srf-drop-ws');
    h.dropHostLink();
    await h.waitHostOffline();
    client.sendInput({ chatId, message: 'held for later', localId: 'L-held' });
    await until(() => harness.built.serverQueue.owes(chatId), 5000, 'message held');

    const res = await h.built.app.inject({ headers: auth, ...request(chatId) });
    expect(res.statusCode).toBe(200);
    await until(() => !harness.built.serverQueue.owes(chatId), 5000, 'queue dropped');
    await client.close();
  });
});
