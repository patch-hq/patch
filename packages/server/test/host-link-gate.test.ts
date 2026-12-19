// The gate every frame from a host passes through before any handler sees it
// (the server queue uses it to keep a chat that still has messages waiting from
// looking finished), on the real inbound link and on the in-process stand-in.

import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { encode, type WireEvent } from '@patch/wire';
import { EPOCH, newLink } from './host-link-fixture.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

class FakeSocket extends EventEmitter {
  send(): void {}
  close(): void {
    this.emit('close');
  }
}

const say = (content: string): WireEvent =>
  ({ type: 'chat.message', chatId: 'c1', role: 'assistant', content, seq: 1 }) as WireEvent;

/** The link takes each frame in turn, so what it did with one is seen a moment later. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe("the inbound link's event gate", () => {
  function setup() {
    const link = newLink();
    const heard: string[] = [];
    link.onEvent((e) => {
      if (e.type === 'chat.message') heard.push(e.content);
    });
    const socket = new FakeSocket();
    link.attach(socket as never, 'd1', EPOCH);
    return { link, heard, socket };
  }
  // A transcript event reaches the server only inside an outbox frame.
  let position = 0;
  const frame = (e: WireEvent): Buffer =>
    Buffer.from(encode({ type: 'host.outbox', position: position++, event: e } as WireEvent));

  it('passes every frame on while no gate is set', async () => {
    const { heard, socket } = setup();
    socket.emit('message', frame(say('a')));
    await flush();
    expect(heard).toEqual(['a']);
  });

  it('passes on the frame the gate returns, which may be a changed copy', async () => {
    const { link, heard, socket } = setup();
    link.setEventGate((e) => (e.type === 'chat.message' ? { ...e, content: 'changed' } : e));
    socket.emit('message', frame(say('a')));
    await flush();
    expect(heard).toEqual(['changed']);
  });

  it('tells the gate which host the frame came from', async () => {
    const { link, heard, socket } = setup();
    const from: Array<string | null> = [];
    link.setEventGate((e, f) => {
      from.push(f);
      return e;
    });
    socket.emit('message', frame(say('a')));
    await flush();
    socket.emit('message', frame(say('b')));
    await flush();
    expect(heard).toEqual(['a', 'b']);
    expect(from).toEqual(['d1', 'd1']);
  });

  it('does not gate a frame injected from inside the server', () => {
    const { link, heard } = setup();
    link.setEventGate((e) => (e.type === 'chat.message' ? { ...e, content: 'gated' } : e));
    link.injectHostEvent(say('injected'));
    expect(heard).toEqual(['injected']);
  });
});

describe("the in-process link's event gate", () => {
  it('passes a frame on, changed, and tells the gate the sender', async () => {
    const link = new InProcessHostLink();
    const heard: string[] = [];
    link.onEvent((e) => {
      if (e.type === 'chat.message') heard.push(e.content);
    });
    await link.emit(say('before any gate'));
    const from: Array<string | null> = [];
    link.setEventGate((e, f) => {
      from.push(f);
      if (e.type !== 'chat.message') return e;
      return { ...e, content: `${e.content}!` };
    });
    await link.emit(say('hello'), 'd7');
    expect(heard).toEqual(['before any gate', 'hello!']);
    expect(from).toEqual(['d7']);
  });

  it('injects past the gate', () => {
    const link = new InProcessHostLink();
    const heard: string[] = [];
    link.onEvent((e) => {
      if (e.type === 'chat.message') heard.push(e.content);
    });
    link.setEventGate((e) => (e.type === 'chat.message' ? { ...e, content: 'gated' } : e));
    link.injectHostEvent(say('injected'));
    expect(heard).toEqual(['injected']);
  });

  it('dropOnlineHost takes an extra host offline, and ignores one it never had', () => {
    const link = new InProcessHostLink();
    const seen: string[] = [];
    link.onHostStatus((id, s) => seen.push(`${id}:${s}`));
    link.addOnlineHost('d2');
    link.dropOnlineHost('nobody');
    link.dropOnlineHost('d2');
    expect(seen).toEqual(['d2:online', 'd2:offline']);
    expect(link.isOnline('d2')).toBe(false);
  });
});
