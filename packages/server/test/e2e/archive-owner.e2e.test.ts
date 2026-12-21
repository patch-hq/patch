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
});
