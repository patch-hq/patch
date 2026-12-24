import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '../../src/testing/fakeSocket.js';
import {
  ANSWER_LIMIT_MS,
  HEARTBEAT_INTERVAL_MS,
  PATIENT_LIMIT_MS,
  PROBE_GAP_MS,
} from '../../src/connection/liveness.js';
import { INITIAL_BACKOFF_MS } from '../../src/connection/reconnect.js';
import { authOk, harness, setActive } from './support.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ACK = { type: 'surface.heartbeat_ack' };
const beats = (socket: FakeSocket): number =>
  socket.frames.filter((f) => f.type === 'surface.heartbeat').length;
const dropped = (socket: FakeSocket): boolean => socket.readyState === 3;

describe('a frame the server owes an answer to', () => {
  it('a heartbeat nothing answers drops the link within the answer limit, and it is redialled after the backoff', () => {
    const h = harness();
    const socket = h.greeted();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS + ANSWER_LIMIT_MS - 1);
    expect(h.states.at(-1)).toBe('connected');
    vi.advanceTimersByTime(1);
    expect(dropped(socket)).toBe(true);
    expect(h.states.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a heartbeat that is answered keeps the link, and says it was proven', () => {
    const h = harness();
    const socket = h.greeted();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    h.hooks.proven.mockClear();
    socket.receive(ACK);
    expect(h.hooks.proven).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS - 1);
    expect(dropped(socket)).toBe(false);
  });

  it('a frame sent into a silent link makes it prove itself, and drops it when it cannot', () => {
    const h = harness({ active: false });
    const socket = h.greeted();
    vi.advanceTimersByTime(PROBE_GAP_MS);
    h.conn.send({ type: 'chat.focus_change', chatId: 'c' });
    expect(socket.frames.slice(-2).map((f) => f.type)).toEqual([
      'chat.focus_change',
      'surface.heartbeat',
    ]);
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(socket)).toBe(true);
    expect(h.states.at(-1)).toBe('reconnecting');
  });

  it('a frame sent into a link asked a moment ago adds no heartbeat', () => {
    const h = harness({ active: false });
    const socket = h.greeted();
    vi.advanceTimersByTime(PROBE_GAP_MS);
    h.conn.send({ type: 'chat.focus_change', chatId: 'a' });
    const before = beats(socket);
    h.conn.send({ type: 'chat.focus_change', chatId: 'b' });
    socket.receive(ACK);
    h.conn.send({ type: 'chat.focus_change', chatId: 'c' });
    expect(beats(socket)).toBe(before);
  });

  it('a frame every 100ms for five minutes on a link that answers at once, adds a heartbeat per gap and no more', () => {
    const h = harness({ active: false });
    const socket = h.greeted();
    const sends = 3_000;
    for (let i = 0; i < sends; i++) {
      vi.advanceTimersByTime(100);
      h.conn.send({ type: 'chat.focus_change', chatId: `c${i}` });
      if (socket.frames.at(-1)?.type === 'surface.heartbeat') socket.receive(ACK);
    }
    expect(beats(socket)).toBeLessThanOrEqual((sends * 100) / PROBE_GAP_MS + 1);
    expect(beats(socket)).toBeLessThan(sends / 10);
    expect(dropped(socket)).toBe(false);
  });

  it('a greeting that never comes drops the socket within the answer limit', () => {
    const h = harness();
    h.opened();
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(FakeSocket.instances[0]!)).toBe(true);
    expect(h.links.at(-1)).toMatchObject({ state: 'reconnecting', dialFailed: true });
  });

  it('on a link whose round trip is 8s, nothing is ever dropped and nothing is asked twice at once', () => {
    const h = harness();
    const socket = h.greeted();
    let owed: number | null = null;
    let seen = beats(socket);
    for (let t = 0; t < 600_000; t += 500) {
      vi.advanceTimersByTime(500);
      if (owed === null && beats(socket) > seen) owed = t + 8_000;
      seen = beats(socket);
      if (owed !== null && t >= owed) {
        socket.receive(ACK);
        owed = null;
      }
    }
    expect(FakeSocket.instances).toHaveLength(1);
    expect(h.states.at(-1)).toBe('connected');
  });

  it('a dial that takes 25s to open and greet is not dropped', () => {
    const h = harness();
    h.conn.connect();
    vi.advanceTimersByTime(25_000);
    FakeSocket.last.open();
    FakeSocket.last.receive(authOk());
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS / 2);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(h.states.at(-1)).toBe('connected');
  });

  it('a debt that begins while pages are still to arrive has the patient limit, and one that began before them does not', () => {
    const h = harness();
    const socket = h.greeted();
    h.conn.history.forward('chat-1');
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS + ANSWER_LIMIT_MS + 1);
    expect(dropped(socket)).toBe(false);
    vi.advanceTimersByTime(PATIENT_LIMIT_MS - ANSWER_LIMIT_MS);
    expect(dropped(socket)).toBe(true);

    const early = harness();
    const first = early.greeted();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    early.conn.history.forward('chat-1');
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(first)).toBe(true);
  });

  it('a send queue that is draining is a live link, and one that is stuck is not', () => {
    const h = harness();
    const socket = h.greeted();
    socket.bufferedAmount = 4000;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS + ANSWER_LIMIT_MS);
    socket.bufferedAmount = 2000;
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(socket)).toBe(false);
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(socket)).toBe(true);
  });
});

describe('the link may have changed', () => {
  it('an open link is asked for a heartbeat and dropped when it does not answer', () => {
    const h = harness();
    const socket = h.greeted();
    vi.advanceTimersByTime(PROBE_GAP_MS);
    h.conn.suspect();
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.heartbeat' });
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(socket)).toBe(true);
  });

  it('coming back to the front after a long quiet time keeps a link that answers', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive(ACK);
    setActive(h, false);
    vi.advanceTimersByTime(300_000);
    setActive(h, true);
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.heartbeat' });
    socket.receive(ACK);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS - 1);
    expect(dropped(socket)).toBe(false);
    expect(h.states.at(-1)).toBe('connected');
  });

  it('coming back to the front drops a link that does not answer within the answer limit', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive(ACK);
    setActive(h, false);
    vi.advanceTimersByTime(5_000);
    setActive(h, true);
    vi.advanceTimersByTime(ANSWER_LIMIT_MS);
    expect(dropped(socket)).toBe(true);
  });
});

describe('how long to wait before dialling again', () => {
  const lifetimes = async (lifetime: number): Promise<number> => {
    const h = harness();
    const waits: number[] = [];
    h.conn.onLink({ retryAt: (at) => at !== null && waits.push(at - Date.now()) });
    h.opened().drop(1006);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    FakeSocket.last.open();
    FakeSocket.last.drop(1006);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS * 2);
    const socket = FakeSocket.last;
    socket.open();
    socket.receive(authOk());
    vi.advanceTimersByTime(lifetime);
    if (!dropped(socket)) socket.drop(1006);
    return waits.at(-1)!;
  };

  it('a connection that lasted 0.2s, shorter than the wait before it, keeps backing off', async () => {
    expect(await lifetimes(200)).toBe(INITIAL_BACKOFF_MS * 4);
  });

  it('a connection that lasted 5s, longer than the 2s wait before it, redials quickly', async () => {
    expect(await lifetimes(5_000)).toBe(INITIAL_BACKOFF_MS);
  });

  it('a connection that lasted 20s redials quickly', async () => {
    expect(await lifetimes(20_000)).toBe(INITIAL_BACKOFF_MS);
  });
});
