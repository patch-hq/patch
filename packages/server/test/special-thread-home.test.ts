// spec/06 § Where special threads run — the Manager belong to the
// Manager host. A copy another host still carries is not the account's.

import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { encode, type WireEvent } from '@patch/wire';
import { EPOCH, newLink } from './host-link-fixture.js';

class FakeSocket extends EventEmitter {
  send(): void {}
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

describe('special threads come only from the Manager host', () => {
  function setup(home: string | null) {
    const link = newLink({ managerHostId: () => home });
    const heard: Array<[string, string | null]> = [];
    link.onEvent((e, from) => {
      if (e.type === 'chat.message') heard.push([e.chatId, from]);
    });
    const sockets = { home: new FakeSocket(), other: new FakeSocket() };
    link.attach(sockets.home as never, 'home', EPOCH);
    link.attach(sockets.other as never, 'other', EPOCH);
    return { heard, sockets };
  }

  it('passes on the Manager from the Manager host only', async () => {
    const { heard, sockets } = setup('home');
    sockets.home.emit('message', frame('thread_manager'));
    await flush();
    sockets.other.emit('message', frame('thread_manager'));
    await flush();
    expect(heard).toEqual([['thread_manager', 'home']]);
  });

  it('still passes on every ordinary chat from any host', async () => {
    const { heard, sockets } = setup('home');
    sockets.other.emit('message', frame('chat-1'));
    await flush();
    sockets.home.emit('message', frame('chat-2'));
    await flush();
    expect(heard).toEqual([
      ['chat-1', 'other'],
      ['chat-2', 'home'],
    ]);
  });

  it('drops nothing while no Manager host is known', async () => {
    const { heard, sockets } = setup(null);
    sockets.other.emit('message', frame('thread_manager'));
    await flush();
    expect(heard).toEqual([['thread_manager', 'other']]);
  });
});
