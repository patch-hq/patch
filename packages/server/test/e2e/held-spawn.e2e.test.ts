// spec/12 § Changes on the socket: a new chat the server holds for an away host is the server's to carry. Holding it
// is the change done; what the host then says (takes it, or refuses it) is recorded on the chat, where every device,
// and a device that reloads, reads it.

import { describe, it, expect, afterEach } from 'vitest';
import { startHarness, record, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

const CHAT = 'held-chat-1';

async function holdSpawn(harness: E2EHarness, jwt: string) {
  const res = await harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${jwt}` },
    payload: { hostId: harness.hostId, folder: harness.folder, chatId: CHAT, localId: CHAT },
  });
  expect(res.statusCode).toBe(202);
}

async function row(harness: E2EHarness, jwt: string) {
  const res = await harness.built.app.inject({
    method: 'GET',
    url: `/api/chats/${CHAT}`,
    headers: { authorization: `Bearer ${jwt}` },
  });
  return res.json() as { chatStatus?: { state: string; message?: string } };
}

describe('e2e: a new chat held for an away host', () => {
  it('a host that refuses it on its return leaves the chat saying why, for every device and after a reload', async () => {
    h = await startHarness({
      hostBackoffMs: [900, 900],
      refuseSpawn: { code: 'no_model_catalogue', message: 'no last-used model on this host' },
    });
    const jwt = await h.mintSurface('srf-held-a');
    const a = await h.connectSurface('srf-held-a-ws');
    expect(h.dropHostLink()).toBe(true);
    await h.waitHostOffline();
    await holdSpawn(h, jwt);
    a.sendInput({ chatId: CHAT, message: 'first words', localId: 'L1' });
    const states = record(a, ['chat.state', 'chat.dequeued']);

    await h.waitHostOnline(8000);
    await until(
      async () => (await h!.built.chatState.open(CHAT))?.chatStatus?.state === 'failed',
      6000,
      'the chat says it could not start',
    );
    const failed = (await row(h, jwt)).chatStatus;
    expect(failed?.message).toContain('no last-used model');
    // The first message is not lost: the chat quotes it, and the device is told it is taken off the queue.
    expect(failed?.message).toContain('first words');
    await until(
      () => states.some((e) => e.type === 'chat.dequeued' && e.localId === 'L1'),
      3000,
      'the device is told its message is not going',
    );
    expect(h.built.serverQueue.owes(CHAT)).toBe(false);

    // The device that was there heard it.
    await until(
      () =>
        states.some(
          (e) => e.type === 'chat.state' && e.chatId === CHAT && e.chatStatus?.state === 'failed',
        ),
      3000,
      'the first device is told',
    );
    // A second device, and one that comes back later, read it from the server.
    const jwtB = await h.mintSurface('srf-held-b');
    expect((await row(h, jwtB)).chatStatus?.state).toBe('failed');
    const b = await h.connectSurface('srf-held-b-ws');
    const seenByB = record(b, ['chat.state']);
    b.send({ type: 'chat.focus_change', chatId: CHAT });
    await until(
      () => seenByB.some((e) => e.type === 'chat.state' && e.chatId === CHAT),
      3000,
      'a reloaded device is told what the chat says',
    );
    await a.close();
    await b.close();
  }, 40_000);

  it('a host that takes it on its return starts the chat and runs the first message', async () => {
    h = await startHarness({ hostBackoffMs: [900, 900] });
    const jwt = await h.mintSurface('srf-held-ok');
    const a = await h.connectSurface('srf-held-ok-ws');
    expect(h.dropHostLink()).toBe(true);
    await h.waitHostOffline();
    await holdSpawn(h, jwt);
    a.sendInput({ chatId: CHAT, message: 'first words', localId: 'L1' });
    await h.waitHostOnline(8000);
    await until(
      async () => {
        const s = (await row(h!, jwt)).chatStatus?.state;
        return s === 'idle';
      },
      8000,
      'the chat ran its first turn',
    );
    expect((await row(h, jwt)).chatStatus?.state).toBe('idle');
    await a.close();
  }, 40_000);
});
