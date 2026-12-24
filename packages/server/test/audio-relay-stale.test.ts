import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { AudioSessionRouter, registerAudioRelayRoute } from '../src/audio-relay.js';
import { makeRefuseAway } from '../src/host-away-refusal.js';

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: unknown[] = [];
  pings = 0;
  terminated = false;
  send(d: unknown): void {
    this.sent.push(d);
  }
  close(): void {
    this.readyState = WebSocket.CLOSED;
  }
  ping(): void {
    this.pings++;
  }
  terminate(): void {
    this.terminated = true;
    this.readyState = WebSocket.CLOSED;
  }
}

function setup(hostOnline = true) {
  let handler: (s: FakeSocket, req: { params: { sessionId: string } }) => void = () => {};
  const app = {
    addHook: () => {},
    get: (_p: string, _o: unknown, h: typeof handler) => {
      handler = h;
    },
  };
  const router = new AudioSessionRouter();
  router.record('x', 'h1', 's1');
  const calls = registerAudioRelayRoute(app as never, {
    logger: { warn() {}, info() {}, error() {} } as never,
    router,
    hostLink: {
      isOnline: () => hostOnline,
      sendTo: () => {},
      onEvent: () => () => {},
      onHostStatus: () => () => {},
    } as never,
    refuseAway: makeRefuseAway({ hostLabel: (id) => id }, { hostAwayKind: () => 'offline' }),
    heartbeatMs: 1000,
    staleMs: 3000,
  });
  return {
    calls,
    connect: () => {
      const s = new FakeSocket();
      handler(s, { params: { sessionId: 'x' } });
      return s;
    },
  };
}

describe('audio relay open-call count', () => {
  afterEach(() => vi.useRealTimers());

  it('stops counting a socket that never answers, and terminates it', () => {
    vi.useFakeTimers();
    const { calls, connect } = setup();
    const s = connect();
    expect(calls.active()).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(calls.active()).toBe(0);
    expect(s.terminated).toBe(true);
  });

  it('keeps counting a socket that answers pings', () => {
    vi.useFakeTimers();
    const { calls, connect } = setup();
    const s = connect();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(1000);
      s.emit('pong');
    }
    expect(calls.active()).toBe(1);
    expect(s.terminated).toBe(false);
  });

  it('does not count a socket that is no longer OPEN even before close fires', () => {
    const { calls, connect } = setup();
    const s = connect();
    s.readyState = WebSocket.CLOSING;
    expect(calls.active()).toBe(0);
  });

  it("tells a surface why when the session's host is away, and counts no call", () => {
    const { calls, connect } = setup(false);
    const s = connect();
    expect(calls.active()).toBe(0);
    expect(JSON.parse(String(s.sent[0]))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
      message: 'h1 is offline',
    });
  });
});
