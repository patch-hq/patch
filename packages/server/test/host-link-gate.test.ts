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

  describe('direction (packages/wire EVENT_DIRECTIONS)', () => {
    const bare = (e: WireEvent): Buffer => Buffer.from(encode(e));
    const hostInfo = (hostId: string): WireEvent =>
      ({
        type: 'host.host',
        voiceLocal: { whisper: false, parakeet: false, kokoro: false },
        voiceCatalog: {},
        autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
        hostId,
        hostName: 'box',
        platform: 'linux',
        arch: 'x64',
        hostVersion: '1.0.0',
        updateAvailable: false,
        permissionModeDefault: 'auto',
        backends: [],
        components: [],
        harnessMemoryEnabled: true,
        unsupportedMcpEntries: [],
        keepAwakeOnAc: false,
        voiceUsage: {
          monthUsd: 0,
          monthCalls: 0,
          allUsd: 0,
          allCalls: 0,
          monthTokens: 0,
          allTokens: 0,
          monthSubscriptionTokens: 0,
          allSubscriptionTokens: 0,
          monthCredits: 0,
          allCredits: 0,
        },
        questionExpiry: false,
        questionExpirySeconds: 60,
        mcpTools: {},
      }) as never;
    function listening() {
      const { link, socket } = setup();
      const seen: WireEvent[] = [];
      link.onEvent((e) => void seen.push(e));
      return { seen, socket };
    }

    it('refuses a type only the server sends, so a host cannot sign surfaces out', async () => {
      const { seen, socket } = listening();
      socket.emit('message', bare({ type: 'auth.revoked', reason: 'revoked' } as WireEvent));
      socket.emit('message', bare({ type: 'host.offline', hostId: 'd1' }));
      await flush();
      expect(seen).toEqual([]);
    });

    it('refuses a description of another host before anything stores it', async () => {
      const { seen, socket } = listening();
      socket.emit('message', bare(hostInfo('d2')));
      await flush();
      expect(seen).toEqual([]);
    });

    it('passes on a frame that names its sender', async () => {
      const { seen, socket } = listening();
      socket.emit('message', bare(hostInfo('d1')));
      await flush();
      expect(seen.map((e) => e.type)).toEqual(['host.host']);
    });

    it('passes on a spawn that names the host it is for', async () => {
      const { seen, socket } = listening();
      socket.emit(
        'message',
        bare({
          type: 'patch.spawn',
          requestId: 'r1',
          sourceChatId: 'c1',
          hostId: 'd2',
          folder: '/work',
          prompt: 'go',
        } as WireEvent),
      );
      await flush();
      expect(seen.map((e) => e.type)).toEqual(['patch.spawn']);
    });

    it('carries on after a refusal: the socket stays open', async () => {
      const { heard, socket } = setup();
      let closed = false;
      socket.on('close', () => (closed = true));
      socket.emit('message', bare({ type: 'auth.revoked', reason: 'revoked' } as WireEvent));
      socket.emit('message', frame(say('after')));
      await flush();
      expect(closed).toBe(false);
      expect(heard).toEqual(['after']);
    });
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
