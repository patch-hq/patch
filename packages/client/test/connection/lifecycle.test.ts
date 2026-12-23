import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RESTART_RETRY_MS,
  RESTART_WINDOW_MS,
  CLOSE_SERVER_RESTARTING,
  restartingReason,
} from '@patch/wire';
import { FakeSocket } from '../../src/testing/fakeSocket.js';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_LIVENESS_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
} from '../../src/connection/liveness.js';
import { CONNECT_TIMEOUT_MS, INITIAL_BACKOFF_MS } from '../../src/connection/reconnect.js';
import { authOk, harness, setActive } from './support.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('dialling', () => {
  it('sends the hello with the credential on open and says connected only once the server greets', () => {
    const h = harness();
    h.conn.connect();
    expect(h.states).toEqual(['connecting']);
    const socket = h.socket();
    expect(socket.url).toBe('ws://test/ws');
    socket.open();
    expect(h.states).toEqual(['connecting']);
    socket.receive(authOk());
    expect(h.states).toEqual(['connecting', 'connected']);
    expect(socket.frames[0]).toMatchObject({ type: 'hello', auth: 'jwt' });
    expect(h.hooks.opened).toHaveBeenCalledWith('ws://test/ws');
    expect(h.hooks.started).toHaveBeenCalledOnce();
  });

  it('connecting twice opens one socket', () => {
    const h = harness();
    h.conn.connect();
    h.conn.connect();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('with no credential ends at once and tells the surface it was never linked', () => {
    const h = harness({ credential: null });
    h.conn.connect();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(h.platform.credential.refused).toHaveBeenCalledWith('this device is not linked yet', {
      neverLinked: true,
    });
    expect(h.states).toEqual(['offline']);
    expect(h.hooks.stopped).toHaveBeenCalled();
  });

  it('abandons a dial that neither opens nor fails and dials again', () => {
    const h = harness();
    h.conn.connect();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[0]!.readyState).toBe(3);
  });

  it('does not abandon a dial that opened', () => {
    const h = harness();
    h.opened();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS * 2);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('ignores errors; the close that follows carries the news', () => {
    const h = harness();
    h.opened().onerror?.({});
    expect(h.states).toEqual(['connecting']);
  });
});

describe('the greeting', () => {
  it('starts the heartbeat, announces the open chat, resumes the feed and tells the features', () => {
    const h = harness();
    h.conn.focus(() => 'chat-1');
    h.conn.follow(() => ['chat-1']);
    const socket = h.greeted();
    expect(socket.frames.map((f) => f.type)).toEqual(['hello', 'chat.focus_change', 'feed.resume']);
    expect(socket.frames[1]).toMatchObject({ chatId: 'chat-1' });
    expect(socket.frames[2]).toMatchObject({ follow: [{ chatId: 'chat-1', after: -1 }] });
    expect(h.hooks.authenticated).toHaveBeenCalledOnce();
    expect(h.platform.credential.ensureDeviceKey).toHaveBeenCalledOnce();
    expect(h.platform.report.endCondition).toHaveBeenCalledWith('serverTooOld');
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.heartbeat' });
  });

  it('announces no chat when none is open, and says nothing when no source is registered', () => {
    const h = harness();
    h.conn.focus(() => null);
    expect(h.greeted().frames).toContainEqual({ type: 'chat.focus_change', chatId: null });
    const bare = harness();
    expect(bare.greeted().frames.map((f) => f.type)).toEqual(['hello', 'feed.resume']);
  });

  it('a connection made while hidden says so instead of starting the heartbeat', () => {
    const h = harness({ active: false });
    const socket = h.greeted();
    expect(socket.frames.map((f) => f.type)).toContain('surface.backgrounded');
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    expect(socket.frames.some((f) => f.type === 'surface.heartbeat')).toBe(false);
  });

  it('reports a device key that could not be registered without failing the greeting', async () => {
    const h = harness();
    vi.mocked(h.platform.credential.ensureDeviceKey).mockRejectedValueOnce(new Error('no key'));
    h.greeted();
    await vi.advanceTimersByTimeAsync(0);
    expect(console.error).toHaveBeenCalledWith(
      '[patch] could not register this device key:',
      'no key',
    );
  });

  it('keeps backing off until the greeting: an accepted upgrade proves nothing', () => {
    const h = harness();
    const delays: number[] = [];
    h.conn.onLink({ retryAt: (at) => at !== null && delays.push(at - Date.now()) });
    h.opened().drop(1011);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    FakeSocket.last.open();
    FakeSocket.last.drop(1011);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS * 2);
    FakeSocket.last.open();
    FakeSocket.last.receive(authOk());
    FakeSocket.last.drop(1011);
    expect(delays).toEqual([INITIAL_BACKOFF_MS, INITIAL_BACKOFF_MS * 2, INITIAL_BACKOFF_MS]);
  });
});

describe('sending', () => {
  it('send throws while the socket is not open and safeSend does nothing', () => {
    const h = harness();
    expect(() => h.conn.send({ type: 'surface.heartbeat' })).toThrow('not connected');
    h.conn.safeSend({ type: 'surface.heartbeat' });
    const socket = h.opened();
    h.conn.send({ type: 'surface.heartbeat' });
    h.conn.safeSend({ type: 'surface.foregrounded' });
    expect(socket.frames.slice(1).map((f) => f.type)).toEqual([
      'surface.heartbeat',
      'surface.foregrounded',
    ]);
  });

  it('a focus change to no chat stops watching every chat the feed does not follow', () => {
    const h = harness();
    h.conn.follow(() => ['kept']);
    h.greeted();
    const drop = vi.spyOn(h.conn.history, 'dropWatch');
    h.conn.send({ type: 'chat.focus_change', chatId: 'other' });
    expect(drop).not.toHaveBeenCalled();
    h.conn.send({ type: 'chat.focus_change', chatId: null });
    expect(drop).toHaveBeenCalledWith(new Set(['kept']));
  });
});

describe('reconnecting', () => {
  it('a dropped link says reconnecting, redials after the backoff and doubles it, capped', () => {
    const h = harness();
    h.opened().drop();
    expect(h.states.at(-1)).toBe('reconnecting');
    expect(h.hooks.closed).toHaveBeenCalledWith(
      expect.objectContaining({ code: 1006, current: true, dropped: true }),
    );
    let waited = INITIAL_BACKOFF_MS;
    for (let i = 0; i < 7; i++) {
      vi.advanceTimersByTime(waited);
      expect(FakeSocket.instances).toHaveLength(i + 2);
      FakeSocket.last.drop();
      waited = Math.min(waited * 2, 30_000);
    }
    expect(h.hooks.retryAt).toHaveBeenLastCalledWith(Date.now() + 30_000);
  });

  it('stays reconnecting through the redials instead of flipping back to connecting', () => {
    const h = harness();
    h.greeted().drop();
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(h.states).toEqual(['connecting', 'connected', 'reconnecting']);
  });

  it('retry now dials at once, abandoning the wait and the old socket', () => {
    const h = harness();
    const first = h.opened();
    first.drop();
    h.conn.reconnectNow();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(h.hooks.retryAt).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS * 2);
    expect(FakeSocket.instances).toHaveLength(2);
    // the replaced socket's late close must not schedule a second dial
    first.onclose?.({ code: 1006 });
    expect(h.hooks.closed).toHaveBeenLastCalledWith(
      expect.objectContaining({ current: false, dropped: false }),
    );
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS * 2);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a frame in flight from a replaced socket is not read', () => {
    const h = harness();
    const first = h.opened();
    h.conn.reconnectNow();
    first.receive(authOk());
    expect(h.hooks.authenticated).not.toHaveBeenCalled();
  });

  it('retry now redials even when the socket it replaces cannot be closed', () => {
    const h = harness();
    const first = h.opened();
    first.close = () => {
      throw new Error('already dead');
    };
    expect(() => h.conn.reconnectNow()).not.toThrow();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('retry now does nothing once closed', () => {
    const h = harness();
    h.opened();
    h.conn.close();
    h.conn.reconnectNow();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('an announced restart is redialled every 250 ms for the window, then backs off as an outage', () => {
    const h = harness();
    h.greeted().drop(CLOSE_SERVER_RESTARTING, restartingReason('1.2.4'));
    expect(h.links.at(-1)).toEqual({ state: 'reconnecting', updating: true, dialFailed: false });
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.drop();
    vi.advanceTimersByTime(RESTART_RETRY_MS);
    expect(FakeSocket.instances).toHaveLength(3);
    vi.advanceTimersByTime(RESTART_WINDOW_MS);
    FakeSocket.last.drop();
    expect(h.links.at(-1)).toMatchObject({ updating: false, dialFailed: true });
  });

  it('an unplanned drop is not a restart, and a greeted socket that drops is not a failed dial', () => {
    const h = harness();
    h.greeted().drop(1006);
    expect(h.links.at(-1)).toEqual({ state: 'reconnecting', updating: false, dialFailed: false });
  });

  it('a server that accepts and drops sockets while restarting never reads connected or ends the notice', () => {
    const h = harness();
    h.greeted().drop(CLOSE_SERVER_RESTARTING, restartingReason('1.2.4'));
    for (let i = 0; i < 5; i++) {
      FakeSocket.last.open();
      FakeSocket.last.drop(1006);
      vi.advanceTimersByTime(RESTART_RETRY_MS);
    }
    expect(h.states).toEqual(['connecting', 'connected', 'reconnecting']);
    expect(h.links.slice(2).every((l) => l.updating)).toBe(true);
    FakeSocket.last.open();
    FakeSocket.last.receive(authOk());
    expect(h.links.at(-1)).toEqual({ state: 'connected', updating: false, dialFailed: false });
  });

  it('a dial lost before any greeting says the server did not answer, until it greets', () => {
    const h = harness();
    h.opened().drop(1006);
    expect(h.links.at(-1)).toMatchObject({ state: 'reconnecting', dialFailed: true });
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    FakeSocket.last.open();
    expect(h.links.at(-1)).toMatchObject({ dialFailed: true });
    FakeSocket.last.receive(authOk());
    expect(h.links.at(-1)).toMatchObject({ state: 'connected', dialFailed: false });
  });

  it('a dial that failed with no network is forgotten when the network returns, and it dials at once', () => {
    const h = harness();
    h.opened().drop(1006);
    expect(h.links.at(-1)).toMatchObject({ dialFailed: true });
    const dials = FakeSocket.instances.length;
    h.conn.networkReturned();
    expect(h.links.at(-1)).toEqual({ state: 'reconnecting', updating: false, dialFailed: false });
    expect(FakeSocket.instances).toHaveLength(dials + 1);
  });

  it('the network returning leaves a live link and a closed connection alone', () => {
    const h = harness();
    h.greeted();
    h.conn.networkReturned();
    h.conn.close();
    h.conn.networkReturned();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('a link found dead says reconnecting at once and is redialled after the backoff', () => {
    const h = harness();
    const socket = h.greeted();
    expect(h.conn.forceReconnect('looks orphaned')).toBe(true);
    expect(h.states.at(-1)).toBe('reconnecting');
    expect(socket.readyState).toBe(3);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(h.conn.forceReconnect('again')).toBe(false);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('links found dead one after another back off further each time', () => {
    const h = harness();
    h.opened();
    h.conn.forceReconnect('silent');
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    FakeSocket.last.open();
    h.conn.forceReconnect('silent again');
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(3);
  });
});

describe('liveness', () => {
  it('redials after silence', () => {
    const h = harness();
    h.greeted();
    vi.advanceTimersByTime(HEARTBEAT_LIVENESS_TIMEOUT_MS + HEARTBEAT_INTERVAL_MS);
    expect(h.states.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a link asked to prove itself that answers stays up and says it was proven', () => {
    const h = harness();
    const socket = h.greeted();
    h.conn.proveLink();
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.heartbeat' });
    socket.receive({ type: 'surface.heartbeat_ack' });
    expect(h.hooks.proven).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS * 2);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(h.states.at(-1)).toBe('connected');
  });

  it('a link asked to prove itself that stays silent is dropped and redialled after the backoff', () => {
    const h = harness({ active: false });
    const socket = h.greeted();
    h.conn.proveLink();
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
    expect(socket.readyState).toBe(3);
    expect(h.states.at(-1)).toBe('reconnecting');
    expect(h.hooks.proven).not.toHaveBeenCalled();
    vi.advanceTimersByTime(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('doubts arriving while a probe waits share it', () => {
    const h = harness({ active: false });
    const socket = h.greeted();
    const before = socket.sent.length;
    for (let i = 0; i < 50; i++) h.conn.proveLink();
    expect(socket.sent.length - before).toBe(1);
    socket.receive({ type: 'surface.heartbeat_ack' });
    expect(h.hooks.proven).toHaveBeenCalledOnce();
  });

  it('traffic of any kind keeps the link alive', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive({ type: 'surface.heartbeat_ack' });
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
      socket.receive('not even a frame');
    }
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('a heartbeat that fires with the socket not open sends nothing and judges nothing', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive({ type: 'surface.heartbeat_ack' });
    socket.readyState = 2;
    vi.advanceTimersByTime(HEARTBEAT_LIVENESS_TIMEOUT_MS * 2);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe('the surface in front of the user', () => {
  it('going away stops the heartbeat and says so; coming back starts it, says so and tells the features', () => {
    const h = harness();
    const socket = h.greeted();
    setActive(h, false);
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.backgrounded' });
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    expect(socket.frames.filter((f) => f.type === 'surface.heartbeat')).toHaveLength(0);
    setActive(h, true);
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.foregrounded' });
    expect(h.hooks.foregrounded).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.heartbeat' });
  });

  it('coming back with no socket dials at once instead of sitting out the backoff', () => {
    const h = harness();
    h.greeted().drop();
    setActive(h, false);
    expect(FakeSocket.instances).toHaveLength(1);
    setActive(h, true);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('changes with a socket still connecting, or after closing, do nothing', () => {
    const h = harness();
    h.conn.connect();
    setActive(h, false);
    setActive(h, true);
    expect(h.hooks.foregrounded).not.toHaveBeenCalled();
    const closed = harness();
    closed.opened();
    const listener = [...closed.active.listeners][0]!;
    closed.conn.close();
    listener(true);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('the desktop popover drives the heartbeat directly', () => {
    const h = harness();
    const socket = h.greeted();
    h.conn.background();
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.backgrounded' });
    h.conn.foreground();
    expect(socket.frames.at(-1)).toMatchObject({ type: 'surface.foregrounded' });
    h.conn.foreground();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(socket.frames.filter((f) => f.type === 'surface.heartbeat')).toHaveLength(1);
  });
});

describe('closing', () => {
  it('commits what was received, stops everything and says offline and stopped', () => {
    const h = harness();
    const socket = h.greeted();
    h.conn.close();
    expect(h.states.at(-1)).toBe('offline');
    expect(h.hooks.stopped).toHaveBeenCalledOnce();
    expect(h.active.listeners.size).toBe(0);
    expect(socket.readyState).toBe(3);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 5);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(h.hooks.closed).toHaveBeenLastCalledWith(expect.objectContaining({ dropped: false }));
  });

  it('can be connected again afterwards', () => {
    const h = harness();
    h.opened();
    h.conn.close();
    h.conn.connect();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(h.states.at(-1)).toBe('connecting');
  });

  it('closing before ever connecting is harmless', () => {
    const h = harness();
    h.conn.close();
    expect(h.states).toEqual(['offline']);
  });
});

describe('the connection reports what no feature owns', () => {
  it('says once per type that an event has no owner', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive({ type: 'memories.changed' });
    socket.receive({ type: 'memories.changed' });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      '[patch] wire: no owner for memories.changed; it is dropped',
    );
  });
});
