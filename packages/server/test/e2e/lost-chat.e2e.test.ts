// A message to a chat its host no longer has (spec/12 § Guaranteed input delivery): it fails where it was sent
// from, and the chat's own record keeps the words of every one. REAL server + REAL host over real WebSockets.

import { afterEach, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import type { WireEvent } from '@patch/wire';
import { chatDirOf } from '../../../host/src/meta.js';
import { record, startHarness, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function lostChat(harness: E2EHarness, jwt: string): Promise<string> {
  const res = await harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${jwt}` },
    payload: { hostId: harness.hostId, folder: harness.folder },
  });
  expect(res.statusCode).toBe(202);
  const { chatId } = res.json() as { chatId: string };
  await until(() => harness.daemon.chatState.has(chatId), 3000, 'chat on the host');
  rmSync(chatDirOf(harness.daemon.metaStore, chatId), { recursive: true, force: true });
  harness.daemon.chatState.delete(chatId);
  return chatId;
}

describe('e2e: a chat its host has lost', () => {
  it('refuses the CLI and the app, and its record keeps every message whole', async () => {
    h = await startHarness();
    const jwt = await h.mintSurface('srf-lost');
    const headers = { authorization: `Bearer ${jwt}` };
    const chatId = await lostChat(h, jwt);
    const sendTo = (message: string) =>
      h!.built.app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/send-to`,
        headers,
        payload: { message },
      });

    const long = 'a long instruction, '.repeat(40);
    const both = await Promise.all([sendTo(long), sendTo('second')]);
    for (const res of both) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({
        error: 'chat_not_found',
        message: expect.stringContaining('no longer has this chat'),
      });
    }

    const app = await h.connectSurface('srf-lost-app');
    const errors = record(app, ['chat.error']);
    app.send({ type: 'chat.focus_change', chatId });
    app.sendInput({ chatId, message: 'from the app', localId: 'A1' });
    await until(() => errors.length > 0, 3000, 'the app is told');
    expect(errors[0]).toMatchObject({ rejectedLocalId: 'A1', error: { code: 'chat_not_found' } });

    const history = await h.built.app.inject({ url: `/api/chats/${chatId}/history`, headers });
    const kept = (history.json() as { events: WireEvent[] }).events.flatMap((e) =>
      e.type === 'chat.error' ? [e.error.message] : [],
    );
    for (const words of [long, 'second', 'from the app']) {
      expect(kept.filter((m) => m.includes(`“${words}”`))).toHaveLength(1);
    }
    expect(h.built.serverQueue.owes(chatId)).toBe(false);
    await app.close();
  }, 30_000);

  it('reads failed with why, and still does when its host comes back without it', async () => {
    h = await startHarness();
    const jwt = await h.mintSurface('srf-lost-status');
    const chatId = await lostChat(h, jwt);
    const status = () => h!.built.chatState.held(chatId)?.chatStatus;
    await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/send-to`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { message: 'hello' },
    });
    const lost = { state: 'failed', reason: 'chat_not_found' };
    expect(status()).toMatchObject(lost);
    await h.restartHost();
    await until(() => h!.built.chatState.hasSynced(h!.hostId), 5000, 'host synced');
    await until(() => status()?.state === 'failed', 5000, 'the status read again');
    expect(status()).toMatchObject(lost);
  }, 30_000);

  it('a message to a chat its host has is answered once the host took it', async () => {
    h = await startHarness();
    const jwt = await h.mintSurface('srf-live');
    const headers = { authorization: `Bearer ${jwt}` };
    const made = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers,
      payload: { hostId: h.hostId, folder: h.folder },
    });
    const { chatId } = made.json() as { chatId: string };
    await until(() => h!.daemon.chatState.has(chatId), 3000, 'chat on the host');
    const send = () =>
      h!.built.app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/send-to`,
        headers,
        payload: { message: 'hello', localId: 'same' },
      });
    expect((await send()).json()).toMatchObject({ ok: true, queued: true });
    expect((await send()).json()).toMatchObject({ ok: true, queued: true });
    h.dropHostLink();
    await h.waitHostOffline();
    const held = await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/send-to`,
      headers,
      payload: { message: 'while away' },
    });
    expect(held.json()).toMatchObject({ ok: true, queued: true });
  }, 30_000);
});
