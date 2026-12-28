// spec/12 § Changes on the socket: a new chat the server holds for an away host is the server's to carry. Holding it
// is the change done; what the host then says (takes it, or refuses it) is recorded on the chat, where every device,
// and a device that reloads, reads it.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { WireTestClient } from '@patch/wire/test-client';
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
    // The first message is not lost: it is in a new-chat draft (not quoted), and the device is told it is off the queue.
    expect(failed?.message).toContain('in a new-chat draft');
    expect(failed?.message).not.toContain('first words');
    expect(failed?.message).not.toContain('..');
    expect(h.built.newChatDrafts.list().map((d) => d.text)).toEqual(['first words']);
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

  it('a refused first message, long, with its prompt and a file, is whole in a draft on every device, and sending it makes one chat', async () => {
    const files = mkdtempSync(join(tmpdir(), 'patch-held-files-'));
    process.env['PATCH_ATTACHMENTS_DIR'] = files;
    const opts: Parameters<typeof startHarness>[0] = {
      hostBackoffMs: [900, 900],
      refuseSpawn: { code: 'folder_not_found', message: 'Folder not found.' },
    };
    try {
      h = await startHarness(opts);
      const jwt = await h.mintSurface('srf-held-long');
      const a = await h.connectSurface('srf-held-long-ws');
      expect(h.dropHostLink()).toBe(true);
      await h.waitHostOffline();
      const prompt = 'Start by reading the failing build. '.repeat(4);
      const long =
        'Then change every call site of the old helper, keeping the tests green. '.repeat(5);
      expect(long.length).toBeGreaterThan(300);
      const res = await h.built.app.inject({
        method: 'POST',
        url: '/api/chats',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          hostId: h.hostId,
          folder: h.folder,
          chatId: CHAT,
          localId: CHAT,
          prompt,
          model: 'sonnet',
        },
      });
      expect(res.statusCode).toBe(202);
      // The file is on the server as a file sent into the chat is; the host cannot take it yet.
      mkdirSync(join(files, CHAT), { recursive: true });
      writeFileSync(join(files, CHAT, 'att1'), 'the file bytes');
      a.send({
        type: 'chat.input',
        chatId: CHAT,
        message: long,
        localId: 'L1',
        attachments: [{ id: 'att1', name: 'notes.txt', mimeType: 'text/plain', kind: 'file' }],
      });
      await until(() => h!.built.serverQueue.owes(CHAT), 3000, 'the message is held');
      const b = await h.connectSurface('srf-held-long-b');
      const seenByB = record(b, ['new_chat_draft.updated', 'new_chat_draft.attachments_changed']);
      await h.waitHostOnline(8000);
      await until(
        async () => (await h!.built.chatState.open(CHAT))?.chatStatus?.state === 'failed',
        6000,
        'the chat says it could not start',
      );
      const draft = h.built.newChatDrafts.list()[0]!;
      // Everything the person wrote, whole.
      expect(draft.text).toBe(`${prompt}\n\n${long}`);
      expect(draft).toMatchObject({ hostId: h.hostId, folder: h.folder, model: 'sonnet' });
      expect(h.built.newChatAttachments.get(draft.id).map((r) => r.name)).toEqual(['notes.txt']);
      const file = await h.built.app.inject({
        method: 'GET',
        url: `/api/new-chat-drafts/${draft.id}/attachment/att1`,
        headers: { authorization: `Bearer ${jwt}` },
      });
      expect(file.body).toBe('the file bytes');
      // The chat says where it went, and the queue is empty.
      const reason = (await row(h, jwt)).chatStatus?.message ?? '';
      expect(reason).toContain('Folder not found');
      expect(reason).toContain('new-chat draft');
      expect(reason).not.toContain('..');
      expect(h.built.serverQueue.owes(CHAT)).toBe(false);
      // A device that was connected is told of the draft; one that connects later is greeted with it.
      await until(
        () =>
          seenByB.some(
            (e) => e.type === 'new_chat_draft.updated' && e.draft.text === `${prompt}\n\n${long}`,
          ) &&
          seenByB.some(
            (e) =>
              e.type === 'new_chat_draft.attachments_changed' &&
              e.attachments.some((f) => f.name === 'notes.txt'),
          ),
        3000,
        'the second device is told of the draft and its file',
      );
      const late = new WireTestClient({
        url: `${h.wsUrl}/ws`,
        clientType: 'surface-web',
        auth: await h.mintSurface('srf-held-late'),
      });
      const greeted = record(late, ['new_chat_draft.list', 'new_chat_draft.attachments_list']);
      await late.connect();
      await until(
        () =>
          greeted.some(
            (e) =>
              e.type === 'new_chat_draft.list' &&
              e.drafts.some((d) => d.id === draft.id && d.text === `${prompt}\n\n${long}`),
          ),
        3000,
        'a reloaded device is greeted with the draft',
      );
      await until(
        () =>
          greeted.some(
            (e) =>
              e.type === 'new_chat_draft.attachments_list' &&
              e.drafts.some((x) => x.id === draft.id && x.attachments[0]?.name === 'notes.txt'),
          ),
        3000,
        'a reloaded device is greeted with the file',
      );
      // The host now accepts: sending the draft makes one new chat.
      delete opts.refuseSpawn;
      const sent = await h.built.app.inject({
        method: 'POST',
        url: '/api/chats',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          hostId: draft.hostId,
          folder: draft.folder,
          prompt: draft.text,
          model: draft.model,
        },
      });
      expect(sent.statusCode).toBe(202);
      const listed = await h.built.app.inject({
        method: 'GET',
        url: '/api/chats',
        headers: { authorization: `Bearer ${jwt}` },
      });
      const ids = (listed.json() as { chats: { chatId: string }[] }).chats.map((c) => c.chatId);
      expect(ids.filter((id) => id !== CHAT)).toHaveLength(1);
      await a.close();
      await b.close();
      await late.close();
    } finally {
      delete process.env['PATCH_ATTACHMENTS_DIR'];
      rmSync(files, { recursive: true, force: true });
    }
  }, 60_000);

  it('a held chat the person deletes leaves nothing they wrote behind, whatever the host says of it later', async () => {
    h = await startHarness({
      hostBackoffMs: [900, 900],
      refuseSpawn: { code: 'folder_not_found', message: 'Folder not found' },
    });
    const jwt = await h.mintSurface('srf-held-del');
    const headers = { authorization: `Bearer ${jwt}` };
    expect(h.dropHostLink()).toBe(true);
    await h.waitHostOffline();
    const { app } = h.built;
    const payload = {
      hostId: h.hostId,
      folder: h.folder,
      chatId: CHAT,
      localId: CHAT,
      prompt: 'a private first message',
    };
    expect(
      (await app.inject({ method: 'POST', url: '/api/chats', headers, payload })).statusCode,
    ).toBe(202);
    const gone = await app.inject({ method: 'DELETE', url: `/api/chats/${CHAT}`, headers });
    expect(gone.statusCode).toBeLessThan(300);
    const refusal = new Promise<void>((resolve) => {
      h!.built.hostLink.onEvent((e, from) => {
        if (from !== null && e.type === 'chat.error' && e.chatId === CHAT) resolve();
      });
    });
    await h.waitHostOnline(8000);
    await refusal;
    await new Promise((r) => setTimeout(r, 200));
    expect(h.built.newChatDrafts.list()).toEqual([]);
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
