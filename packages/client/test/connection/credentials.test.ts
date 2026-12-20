import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_CLOSE_REASONS,
  CLOSE_AUTH_FAILED,
  CLOSE_CLIENT_TOO_OLD,
  MIN_SERVER_PROTOCOL,
  RENEWAL_PROTOCOL,
  SESSION_EXPIRED,
} from '@patch/wire';
import { FakeSocket } from '../../src/testing/fakeSocket.js';
import { TOO_OLD_RETRY_MS } from '../../src/connection/reconnect.js';
import { authOk, harness } from './support.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a refused credential', () => {
  it('auth.revoked ends the connection for good and says why', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive({ type: 'auth.revoked', reason: 'surface revoked' });
    expect(h.platform.credential.refused).toHaveBeenCalledWith('surface revoked', {
      neverLinked: false,
    });
    expect(h.states.at(-1)).toBe('offline');
    expect(socket.readyState).toBe(3);
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('a 4401 close with any other reason is a refusal too', () => {
    const h = harness();
    h.opened().close(CLOSE_AUTH_FAILED, 'bad signature');
    expect(h.platform.credential.refused).toHaveBeenCalledWith('bad signature', {
      neverLinked: false,
    });
  });

  it('a server failing to check the hello is dialled again like a dropped link', () => {
    const h = harness();
    h.opened().close(CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.error);
    expect(h.platform.credential.refused).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
  });
});

describe('an expired credential', () => {
  const expire = (h: ReturnType<typeof harness>): FakeSocket => {
    const socket = h.greeted();
    socket.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: RENEWAL_PROTOCOL,
    });
    socket.close(CLOSE_AUTH_FAILED, 'whatever the close says');
    return socket;
  };

  it('is renewed and the connection dialled again, keeping the session', async () => {
    const h = harness();
    expire(h);
    expect(h.states.at(-1)).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.platform.credential.renew).toHaveBeenCalledOnce();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(h.platform.credential.refused).not.toHaveBeenCalled();
  });

  it('is read from the close alone when no frame came ahead of it', async () => {
    const h = harness();
    h.opened().close(CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.expired);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.platform.credential.renew).toHaveBeenCalledOnce();
  });

  it('a second expiry waits for the renewal already running', async () => {
    const h = harness();
    let finish: (v: { kind: 'renewed' }) => void = () => undefined;
    vi.mocked(h.platform.credential.renew).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const first = h.greeted();
    first.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: RENEWAL_PROTOCOL,
    });
    first.close(CLOSE_AUTH_FAILED, 'x');
    const second = FakeSocket.instances.length;
    h.conn.reconnectNow();
    FakeSocket.last.open();
    FakeSocket.last.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: RENEWAL_PROTOCOL,
    });
    FakeSocket.last.close(CLOSE_AUTH_FAILED, 'x');
    expect(h.platform.credential.renew).toHaveBeenCalledOnce();
    finish({ kind: 'renewed' });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances.length).toBeGreaterThan(second);
  });

  it('a renewal the server refuses signs the surface out as an expired session', async () => {
    const h = harness();
    vi.mocked(h.platform.credential.renew).mockResolvedValueOnce({
      kind: 'refused',
      reason: 'revoked',
    });
    expire(h);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.platform.credential.refused).toHaveBeenCalledWith(SESSION_EXPIRED, {
      neverLinked: false,
    });
    expect(console.warn).toHaveBeenCalledWith('[patch] credential renewal refused:', 'revoked');
  });

  it('a renewal that failed is tried again on the usual backoff', async () => {
    const h = harness();
    vi.mocked(h.platform.credential.renew).mockResolvedValueOnce({
      kind: 'failed',
      reason: 'offline',
    });
    expire(h);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a renewal finishing after the connection closed does nothing', async () => {
    const h = harness();
    let finish: (v: { kind: 'renewed' }) => void = () => undefined;
    vi.mocked(h.platform.credential.renew).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    expire(h);
    h.conn.close();
    finish({ kind: 'renewed' });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('on a server too old to renew the pairing stays, it is said once, and the dial slows', () => {
    const h = harness();
    const socket = h.greeted();
    socket.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: RENEWAL_PROTOCOL - 1,
    });
    socket.close(CLOSE_AUTH_FAILED, 'x');
    expect(h.platform.report.error).toHaveBeenCalledWith(expect.anything(), {
      detail: expect.stringContaining('device'),
      condition: 'serverTooOld',
    });
    expect(h.platform.credential.refused).not.toHaveBeenCalled();
    expect(h.states.at(-1)).toBe('offline');
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS - 1);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });
});

describe('a server below the protocol this client needs', () => {
  it('is read from the raw greeting, said once, and dialled slowly; nothing more is read from the socket', () => {
    const h = harness();
    const socket = h.opened();
    socket.receive({
      type: 'auth.ok',
      protocol: MIN_SERVER_PROTOCOL - 1,
      nothing: 'else a current client would require',
    });
    socket.receive(authOk());
    expect(h.hooks.authenticated).not.toHaveBeenCalled();
    expect(h.platform.report.error).toHaveBeenCalledOnce();
    expect(socket.readyState).toBe(3);
    expect(h.states.at(-1)).toBe('offline');
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a greeting that states no protocol predates the field', () => {
    const h = harness();
    h.opened().receive({ type: 'auth.ok' });
    expect(h.platform.report.error).toHaveBeenCalledOnce();
  });

  it('a current server is not mistaken for one, nor are other frames that mention auth.ok', () => {
    const h = harness();
    const socket = h.opened();
    socket.receive({ type: 'memories.changed', note: '"auth.ok"' });
    socket.receive('{ "auth.ok" not json');
    socket.receive(authOk({ protocol: MIN_SERVER_PROTOCOL }));
    expect(h.platform.report.error).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ condition: 'serverTooOld' }),
    );
    expect(h.hooks.authenticated).toHaveBeenCalledOnce();
  });
});

describe('a client the server refuses as too old', () => {
  it('stops dialling when the surface says it cannot be helped by dialling', () => {
    const h = harness();
    h.opened().close(CLOSE_CLIENT_TOO_OLD, 'client too old, update');
    expect(h.platform.clientUpdate.tooOld).toHaveBeenCalledOnce();
    expect(h.states.at(-1)).toBe('offline');
    vi.advanceTimersByTime(300_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('keeps dialling at the interval the surface names, so an update published later is found', () => {
    const h = harness();
    vi.mocked(h.platform.clientUpdate.tooOld).mockReturnValue({ retryMs: TOO_OLD_RETRY_MS });
    h.opened().close(CLOSE_CLIENT_TOO_OLD, 'client too old, update');
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS);
    expect(FakeSocket.instances).toHaveLength(2);
  });
});
