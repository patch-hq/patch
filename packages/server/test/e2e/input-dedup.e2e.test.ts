// A message sent again under the same localId runs once, wherever the first has got to
// (spec/12 § Guaranteed input delivery). REAL server + REAL host over real WebSockets; the SDK is the mock.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { startHarness, until, record, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

async function spawnChat(harness: E2EHarness): Promise<string> {
  const jwt = await harness.mintSurface('srf-d');
  const res = await harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${jwt}` },
    payload: { hostId: harness.hostId, folder: harness.folder },
  });
  expect(res.statusCode).toBe(202);
  return (res.json() as { chatId: string }).chatId;
}

const users = async (harness: E2EHarness, chatId: string): Promise<string[]> => {
  const reader = await harness.connectSurface('srf-d-read');
  const seen: string[] = [];
  reader.on('chat.message', (e) => {
    if (e.chatId === chatId && e.role === 'user') seen.push(e.content);
  });
  reader.history(chatId, { after: -1 });
  await new Promise((r) => setTimeout(r, 400));
  await reader.close();
  return seen;
};

describe('e2e: the same localId sent again runs once', () => {
  it('while the first is running, while another waits behind it, and after both have finished', async () => {
    h = await startHarness({ turnDelayMs: 1200 });
    const client = await h.connectSurface('srf-d-b');
    const acks = record(client, ['chat.input_ack', 'chat.queued']);
    const chatId = await spawnChat(h);
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.has(chatId), 3000, 'chat on the host');

    client.sendInput({ chatId, message: 'first', localId: 'L1' });
    await until(() => h!.sdk.lastOptions() !== undefined, 5000, 'the first turn to start');
    client.sendInput({ chatId, message: 'first', localId: 'L1' });
    client.sendInput({ chatId, message: 'second', localId: 'L2' });
    await until(
      () => acks.some((e) => (e as { localId?: string }).localId === 'L2'),
      3000,
      'L2 held',
    );
    client.sendInput({ chatId, message: 'second', localId: 'L2' });
    client.sendInput({ chatId, message: 'second', localId: 'L2' });

    const replies: string[] = [];
    client.on('chat.message', (e) => {
      if (e.chatId === chatId && e.role === 'assistant') replies.push(e.content);
    });
    await until(() => replies.some((r) => r.includes('second')), 15000, 'the second reply');
    client.sendInput({ chatId, message: 'first', localId: 'L1' });
    client.sendInput({ chatId, message: 'second', localId: 'L2' });
    await new Promise((r) => setTimeout(r, 2500));
    expect(replies.filter((r) => r.includes('first'))).toHaveLength(1);
    expect(replies.filter((r) => r.includes('second'))).toHaveLength(1);
    const record1 = await users(h, chatId);
    expect(record1.filter((m) => m === 'first')).toHaveLength(1);
    expect(record1.filter((m) => m === 'second')).toHaveLength(1);
    await client.close();
  });

  it('while the host is away and the server holds it, and once the host is back', async () => {
    h = await startHarness({ hostBackoffMs: [150, 150] });
    const client = await h.connectSurface('srf-d-b');
    const chatId = await spawnChat(h);
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.has(chatId), 3000, 'chat on the host');
    const replies: string[] = [];
    client.on('chat.message', (e) => {
      if (e.chatId === chatId && e.role === 'assistant') replies.push(e.content);
    });
    expect(h.dropHostLink()).toBe(true);
    await h.waitHostOffline();
    client.sendInput({ chatId, message: 'held', localId: 'L1' });
    client.sendInput({ chatId, message: 'held', localId: 'L1' });
    await h.waitHostOnline();
    await until(() => replies.length >= 1, 8000, 'the reply');
    client.sendInput({ chatId, message: 'held', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 800));
    expect(replies).toHaveLength(1);
    expect((await users(h, chatId)).filter((m) => m === 'held')).toHaveLength(1);
    await client.close();
  });
});

describe('e2e: a message the host refuses after the server took it', () => {
  it('is on the record as the person said it, with the refusal after it, and Retry under a new id runs it', async () => {
    h = await startHarness();
    const client = await h.connectSurface('srf-d-b');
    const seen = record(client, ['chat.error', 'chat.message']);
    const chatId = await spawnChat(h);
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.has(chatId), 3000, 'chat on the host');
    rmSync(h.folder, { recursive: true, force: true });
    client.sendInput({ chatId, message: 'into the void', localId: 'R1' });
    await until(() => seen.some((e) => e.type === 'chat.error'), 5000, 'a refusal');
    const refusal = seen.find((e) => e.type === 'chat.error') as {
      seq?: number;
      causeSeq?: number;
      error: { code: string };
    };
    expect(refusal.error.code).toBe('folder_missing');
    const bubble = seen.find(
      (e) => e.type === 'chat.message' && (e as { role: string }).role === 'user',
    ) as { seq: number; content: string; localId?: string } | undefined;
    expect(bubble).toMatchObject({ content: 'into the void', localId: 'R1' });
    expect(refusal.causeSeq).toBe(bubble!.seq);
    expect(refusal.seq).toBeGreaterThan(bubble!.seq);

    mkdirSync(h.folder, { recursive: true });
    client.send({
      type: 'chat.input',
      chatId,
      message: 'into the void',
      localId: 'R2',
      retryOfSeq: bubble!.seq,
    } as never);
    await until(
      () =>
        seen.some(
          (e) =>
            e.type === 'chat.message' &&
            (e as { role: string; content: string }).role === 'assistant' &&
            (e as { content: string }).content.includes('into the void'),
        ),
      8000,
      'the retry to run',
    );
    await client.close();
  });
});
