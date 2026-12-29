import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { AudioSessionRouter, registerAudioRelayRoute } from '../src/audio-relay.js';
import { HANDSHAKE_DEADLINE_MS } from '../src/edge/index.js';
import { makeRefuseAway } from '../src/host-away-refusal.js';

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: unknown[] = [];
  pings = 0;
  terminated = false;
  private judged = (): void => undefined;
  /** The first frame has been judged: the relay reads on. */
  readonly settled = new Promise<void>((resolve) => (this.judged = resolve));
  send(d: unknown): void {
    this.sent.push(d);
  }
  close(): void {
    this.readyState = WebSocket.CLOSED;
  }
  pause(): void {}
  resume(): void {
    this.judged();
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
  router.record('x', { hostId: 'h1', surfaceId: 's1' });
  const calls = registerAudioRelayRoute(app as never, {
    logger: { warn() {}, info() {}, error() {} } as never,
    router,
    verifyToken: async () => ({ sessionId: 'x', chatId: 'c1' }),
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
  const dial = () => {
    const s = new FakeSocket();
    handler(s, { params: { sessionId: 'x' } });
    return s;
  };
  return {
    calls,
    dial,
    /** Dials and starts the session. */
    connect: async () => {
      const s = dial();
      const start = { type: 'audio.session_start', role: 'voice-call', token: 't' };
      s.emit('message', Buffer.from(JSON.stringify(start)), false);
      await s.settled;
      return s;
    },
  };
}

describe('audio relay open-call count', () => {
  afterEach(() => vi.useRealTimers());

  it('stops counting a socket that never answers, and terminates it', async () => {
    vi.useFakeTimers();
    const { calls, connect } = setup();
    const s = await connect();
    expect(calls.active()).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(calls.active()).toBe(0);
    expect(s.terminated).toBe(true);
  });

  it('keeps counting a socket that answers pings', async () => {
    vi.useFakeTimers();
    const { calls, connect } = setup();
    const s = await connect();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(1000);
      s.emit('pong');
    }
    expect(calls.active()).toBe(1);
    expect(s.terminated).toBe(false);
  });

  it('does not count a socket that is no longer OPEN even before close fires', async () => {
    const { calls, connect } = setup();
    const s = await connect();
    s.readyState = WebSocket.CLOSING;
    expect(calls.active()).toBe(0);
  });

  it("tells a surface why when the session's host is away, and counts no call", async () => {
    const { calls, connect } = setup(false);
    const s = await connect();
    expect(calls.active()).toBe(0);
    expect(JSON.parse(String(s.sent[0]))).toMatchObject({
      type: 'audio.error',
      code: 'host_unreachable',
      message: 'h1 is offline',
    });
  });

  it('a socket that never starts its session is no call, and is closed', () => {
    vi.useFakeTimers();
    const { calls, dial } = setup();
    const s = dial();
    expect(calls.active()).toBe(0);
    vi.advanceTimersByTime(HANDSHAKE_DEADLINE_MS);
    expect(s.readyState).toBe(WebSocket.CLOSED);
    expect(JSON.parse(String(s.sent[0]))).toMatchObject({ code: 'auth_failed' });
  });
});
