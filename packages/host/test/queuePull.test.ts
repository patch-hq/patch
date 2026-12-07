import { describe, it, expect } from 'vitest';
import type { ChatInputEvent, WireEvent } from '@patch/wire';
import pino from 'pino';
import { QueuePullClient } from '../src/queuePull.js';

const item = (localId: string): ChatInputEvent =>
  ({ type: 'chat.input', chatId: 'c1', message: localId, localId }) as ChatInputEvent;

describe('QueuePullClient', () => {
  function make(over: { online?: boolean; timeoutMs?: number } = {}) {
    const sent: WireEvent[] = [];
    const late: { chatId: string; ids: string[] }[] = [];
    const client = new QueuePullClient({
      emit: (e) => sent.push(e),
      isLinkOnline: () => over.online ?? true,
      timeoutMs: over.timeoutMs ?? 50,
    });
    client.attach(
      {
        sendInput: async (o) => {
          late.push({ chatId: o.chatId, ids: [o.localId as string] });
        },
      },
      pino({ level: 'silent' }),
    );
    return { client, sent, late };
  }

  it('asks nothing while the link to the server is down', async () => {
    const { client, sent } = make({ online: false });
    expect(await client.pull('c1')).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('returns what the server answers with, matched to its own request', async () => {
    const { client, sent } = make();
    const pulled = client.pull('c1');
    const request = sent[0] as { type: string; requestId: string; chatId: string };
    expect(request).toMatchObject({ type: 'patch.queue_pull.request', chatId: 'c1' });

    // An answer for some other request changes nothing.
    client.handleResponse({
      type: 'patch.queue_pull.response',
      requestId: 'other',
      items: [item('x')],
    });
    client.handleResponse({
      type: 'patch.queue_pull.response',
      requestId: request.requestId,
      items: [item('L1'), item('L2')],
    });
    expect((await pulled).map((i) => i.localId)).toEqual(['L1', 'L2']);
  });

  it('gives up after the timeout and returns nothing, so the turn is never held up', async () => {
    const { client } = make({ timeoutMs: 20 });
    expect(await client.pull('c1')).toEqual([]);
  });

  it('hands a late answer on instead of losing it', async () => {
    const { client, sent, late } = make({ timeoutMs: 10 });
    await client.pull('c1');
    const { requestId } = sent[0] as { requestId: string };
    client.handleResponse({ type: 'patch.queue_pull.response', requestId, items: [item('L')] });
    expect(late).toEqual([{ chatId: 'c1', ids: ['L'] }]);
    // Only once.
    client.handleResponse({ type: 'patch.queue_pull.response', requestId, items: [item('L')] });
    expect(late).toHaveLength(1);
  });
});
