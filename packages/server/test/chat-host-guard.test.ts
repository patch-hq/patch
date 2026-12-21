// spec/01 § Host outbox — a chat's entries are recorded only from the host its row names.

import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { encode, type WireEvent } from '@patch/wire';
import { EPOCH, newLink } from './host-link-fixture.js';

class FakeSocket extends EventEmitter {
  sent: unknown[] = [];
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(code = 1000, reason = ''): void {
    this.emit('close', code, Buffer.from(reason));
  }
}

// A transcript event reaches the server only inside an outbox frame.
let position = 0;
const frame = (chatId: string): Buffer =>
  Buffer.from(
    encode({
      type: 'host.outbox',
      position: position++,
      event: { type: 'chat.message', chatId, role: 'assistant', content: 'hi', seq: 1 },
    } as WireEvent),
  );

/** The link takes each frame in turn, so what it did with one is seen a moment later. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe('a chat is recorded only from the host its row names', () => {
  function setup(rows: Record<string, string>, bell: string[] = []) {
    const link = newLink({
      resolveChatHost: (chatId) => rows[chatId] ?? null,
      chatName: () => 'Manager',
      hostName: (id) => (id === 'home' ? 'Work Mac' : 'Mac'),
      onRefused: (r) => bell.push(r.message),
    });
    const heard: Array<[string, string | null]> = [];
    link.onEvent((e, from) => {
      if (e.type === 'chat.message') heard.push([e.chatId, from]);
    });
    const sockets = { home: new FakeSocket(), other: new FakeSocket() };
    link.attach(sockets.home as never, 'home', EPOCH);
    link.attach(sockets.other as never, 'other', EPOCH);
    return { heard, sockets };
  }

  it('takes entries from the host the row names', async () => {
    const { heard, sockets } = setup({ chat: 'home' });
    sockets.home.emit('message', frame('chat'));
    await flush();
    expect(heard).toEqual([['chat', 'home']]);
  });

  it('refuses entries from any other host', async () => {
    const { heard, sockets } = setup({ chat: 'home' });
    sockets.other.emit('message', frame('chat'));
    await flush();
    expect(heard).toEqual([]);
  });

  it('tells a host that writes for a chat it no longer holds, once, where the chat lives', async () => {
    const { sockets } = setup({ chat: 'home' });
    sockets.other.emit('message', frame('chat'));
    sockets.other.emit('message', frame('chat'));
    await flush();
    const told = sockets.other.sent
      .map((m) => JSON.parse(String(m)))
      .filter((m) => m.type === 'host.inbox' && m.event.type === 'chat.moved');
    expect(told).toHaveLength(1);
    expect(told[0].event).toMatchObject({ chatId: 'chat', toHostId: 'home' });
  });

  it('says so on the bell once, in plain words, however many entries it sets aside', async () => {
    const bell: string[] = [];
    const { sockets } = setup({ chat: 'home' }, bell);
    sockets.other.emit('message', frame('chat'));
    sockets.other.emit('message', frame('chat'));
    await flush();
    expect(bell).toEqual([
      'Mac sent updates for Manager. They were set aside: it now lives on Work Mac.',
    ]);
  });

  it('takes the first announcement of a chat with no row', async () => {
    const { heard, sockets } = setup({});
    sockets.other.emit('message', frame('chat'));
    await flush();
    expect(heard).toEqual([['chat', 'other']]);
  });
});
