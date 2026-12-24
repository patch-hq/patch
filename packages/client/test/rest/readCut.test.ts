import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureClient,
  request,
  usePresenceStore,
  type CredentialPlatform,
} from '../../src/index.js';
import { isNotReached, linkProven, linkSuspect } from '../../src/rest/hold.js';
import { networkChanged } from '../../src/stores/presenceStore.js';
import { platformBase } from '../memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  refused: vi.fn(),
};
const link = (s: 'connected' | 'reconnecting'): void =>
  usePresenceStore.getState().setConnection(s);
const answered = (): Response => new Response(JSON.stringify({ ok: true }));

let fetchMock: ReturnType<typeof vi.fn>;
let signals: AbortSignal[];

/** The first `hung` fetches never answer until aborted; every later one answers at once. */
function hang(hung: number): void {
  let n = 0;
  fetchMock.mockImplementation((_url: string, init: RequestInit) => {
    signals.push(init.signal as AbortSignal);
    if (n++ >= hung) return Promise.resolve(answered());
    if (init.signal?.aborted) return Promise.reject(init.signal.reason);
    return new Promise((_resolve, reject) =>
      init.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
    );
  });
}

const sent = (n: number): Promise<void> =>
  vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(n));

beforeEach(() => {
  configureClient({ ...platformBase, credential });
  fetchMock = vi.fn();
  signals = [];
  vi.stubGlobal('fetch', fetchMock);
  usePresenceStore.setState({ everConnected: true });
  link('connected');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a read on a connection that may be dead', () => {
  it('is cut and sent again when the socket is replaced while it waits', async () => {
    hang(1);
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    expect(signals[0]!.aborted).toBe(false);
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    expect(signals[0]!.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is cut and sent again when the route changes', async () => {
    hang(1);
    const done = request('/api/x');
    await sent(1);
    networkChanged.emit();
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('begun while the link was down is cut when the socket is next replaced', async () => {
    link('reconnecting');
    hang(1);
    const done = request('/api/x');
    await sent(1);
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is never cut on a link that is unchanged, however long the server takes', async () => {
    vi.useFakeTimers();
    let answer!: () => void;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((resolve, reject) => {
          signals.push(init.signal as AbortSignal);
          answer = () => resolve(answered());
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const done = request('/api/x');
    await vi.advanceTimersByTimeAsync(150_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    answer();
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals[0]!.aborted).toBe(false);
  });

  it('is not cut by the first greeting of a launch', async () => {
    usePresenceStore.setState({ everConnected: false });
    link('reconnecting');
    hang(1);
    const done = request('/api/x').catch((e: unknown) => e);
    await sent(1);
    link('connected');
    await new Promise((r) => setTimeout(r, 10));
    expect(signals[0]!.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    networkChanged.emit();
    await done;
  });

  it('is cut while its body is still on the way', async () => {
    let n = 0;
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      if (n++ > 0) return Promise.resolve(answered());
      const body = new ReadableStream({
        start: (c) =>
          init.signal!.addEventListener('abort', () => c.error(new TypeError('terminated'))),
      });
      return Promise.resolve(new Response(body));
    });
    const done = request('/api/x');
    await sent(1);
    await new Promise((r) => setTimeout(r, 5));
    networkChanged.emit();
    await expect(done).resolves.toEqual({ ok: true });
  });

  it('is released by its caller, and is not sent again', async () => {
    hang(1);
    const stop = new AbortController();
    const done = request('/api/x', { signal: stop.signal }).catch((e: unknown) => e);
    await sent(1);
    stop.abort(new Error('gone'));
    expect(await done).toEqual(new Error('gone'));
    networkChanged.emit();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is not sent again when its caller let go in the same moment', async () => {
    hang(1);
    const stop = new AbortController();
    const done = request('/api/x', { signal: stop.signal }).catch((e: unknown) => e);
    await sent(1);
    networkChanged.emit();
    stop.abort(new Error('gone'));
    expect(await done).toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is released at once by a caller that had already let go', async () => {
    hang(1);
    const stop = new AbortController();
    stop.abort(new Error('gone'));
    await expect(request('/api/x', { signal: stop.signal })).rejects.toThrow('gone');
  });

  it('is no answer when its body fails on a link that has not changed', async () => {
    const off = linkSuspect.subscribe(() => linkProven.emit());
    fetchMock.mockResolvedValue(
      new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) })),
    );
    const failure = await request('/api/x').catch((e: unknown) => e);
    expect(isNotReached(failure)).toBe(true);
    off();
  });

  it('is sent again once per replacement: N waiting reads make N more requests, no more', async () => {
    hang(5);
    const reads = Array.from({ length: 5 }, (_, i) => request(`/api/x${i}`));
    await sent(5);
    link('reconnecting');
    link('connected');
    await Promise.all(reads);
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
});

describe('a write', () => {
  it('is never cut or sent again by a replaced socket or a changed route', async () => {
    hang(1);
    const done = request('/api/x', { method: 'POST', body: {} }).catch((e: unknown) => e);
    await sent(1);
    link('reconnecting');
    link('connected');
    networkChanged.emit();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBeFalsy();
    void done;
  });
});
