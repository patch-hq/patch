// What the server tells surfaces about a waiting message (spec/04 § Message
// queueing): when it goes in, a refusal of a control it cannot do, and a
// message that is lost on the way being sent again rather than sitting silent.
//
// REAL server + REAL host over real WebSockets; the SDK is the mock.

import { describe, it, expect, afterEach } from 'vitest';
import type { ChatQueuedEvent, ChatQueueRefusedEvent, WireEvent } from '@patch/wire';
import { startHarness, until, record, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

async function spawnChat(harness: E2EHarness): Promise<string> {
  const jwt = await harness.mintSurface('srf-q');
  const res = await harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${jwt}` },
    payload: { hostId: harness.hostId, folder: harness.folder },
  });
  expect(res.statusCode).toBe(202);
  return (res.json() as { chatId: string }).chatId;
}

describe('e2e: queue delivery state and refusals', () => {
  it('a waiting message says when it goes in, and a control on one already delivered is refused to the asker', async () => {
    h = await startHarness({ turnDelayMs: 1500 });
    const client = await h.connectSurface('srf-q-b');
    const events = record(client, ['chat.queued', 'chat.dequeued', 'chat.queue_refused']);
    const chatId = await spawnChat(h);
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.has(chatId), 3000, 'chat on the host');

    client.sendInput({ chatId, message: 'first', localId: 'L1' });
    await until(() => h!.sdk.lastOptions() !== undefined, 5000, 'the first turn to start');
    client.sendInput({ chatId, message: 'second', localId: 'L2' });
    await until(() => events.some((e) => e.type === 'chat.queued'), 3000, 'L2 to wait');
    const queued = events.find((e) => e.type === 'chat.queued') as ChatQueuedEvent;
    expect(queued.delivery).toMatchObject({ when: 'tool' });

    // Promote runs it as its own turn; once it has gone in, a later cancel has nothing to cancel.
    client.send({ type: 'chat.promote_request', chatId, localId: 'L2' } as WireEvent);
    await until(
      () => h!.sdk.lastOptions()?.prompt?.toString().includes('second') === true,
      5000,
      'the promoted message to run',
    );
    client.send({ type: 'chat.unqueue_request', chatId, localId: 'L2' } as WireEvent);
    client.send({ type: 'chat.promote_request', chatId, localId: 'never-sent' } as WireEvent);
    await until(
      () => events.filter((e) => e.type === 'chat.queue_refused').length === 2,
      3000,
      'both controls to be refused',
    );
    const refused = events.filter(
      (e) => e.type === 'chat.queue_refused',
    ) as ChatQueueRefusedEvent[];
    expect(refused.map((r) => [r.action, r.localId, r.reason])).toEqual([
      ['unqueue', 'L2', 'delivered'],
      ['promote', 'never-sent', 'unknown'],
    ]);
    await client.close();
  });

  it('a message lost on its way to the host is sent again by the sweep, not left silent', async () => {
    h = await startHarness({ serverQueueStuck: { stuckMs: 300, sweepMs: 50 } });
    const client = await h.connectSurface('srf-q-c');
    const chatId = await spawnChat(h);
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.has(chatId), 3000, 'chat on the host');

    h.dropNextInput('L1');
    client.sendInput({ chatId, message: 'lost on the way', localId: 'L1' });
    await until(
      () => h!.sdk.lastOptions()?.prompt?.toString().includes('lost on the way') === true,
      5000,
      'the sweep to send the lost message again and the host to run it',
    );
    await client.close();
  });
});
