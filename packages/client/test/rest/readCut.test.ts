import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureClient,
  request,
  requestResponse,
  usePresenceStore,
  type CredentialPlatform,
} from '../../src/index.js';
import { networkChanged } from '../../src/stores/presenceStore.js';
import { platformBase } from '../memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  sign: () => null,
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
  it('is sent again beside the first when the socket is replaced, and the first is not cut', async () => {
    hang(1);
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is answered by the first when that is the one that answers, and the second is let go', async () => {
    const answers: (() => void)[] = [];
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((resolve, reject) => {
          signals.push(init.signal as AbortSignal);
          answers.push(() => resolve(answered()));
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    link('connected');
    await sent(2);
    answers[0]!();
    await expect(done).resolves.toEqual({ ok: true });
    expect(signals[0]!.aborted).toBe(false);
    expect(signals[1]!.aborted).toBe(true);
  });

  it('finishes a read that takes longer than the link lasts, with a bounded number of requests', async () => {
    vi.useFakeTimers();
    let flying = 0;
    let most = 0;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((resolve, reject) => {
          signals.push(init.signal as AbortSignal);
          most = Math.max(most, ++flying);
          const timer = setTimeout(() => {
            flying--;
            resolve(answered());
          }, 12_000);
          init.signal!.addEventListener('abort', () => {
            flying--;
            clearTimeout(timer);
            reject(init.signal!.reason);
          });
        }),
    );
    const done = request('/api/x');
    for (let t = 0; t < 10; t += 5) {
      await vi.advanceTimersByTimeAsync(5000);
      link('reconnecting');
      link('connected');
    }
    await vi.advanceTimersByTimeAsync(5000);
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(most).toBeLessThanOrEqual(2);
    expect(signals[0]!.aborted).toBe(false);
  });

  it('keeps only the oldest and the newest when the socket is replaced again', async () => {
    hang(2);
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    link('connected');
    await sent(2);
    link('reconnecting');
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    expect(signals).toHaveLength(3);
    expect(signals[1]!.aborted).toBe(true);
  });

  it('is cut at once, not sent beside, when the route changes', async () => {
    hang(1);
    const done = request('/api/x');
    await sent(1);
    networkChanged.emit();
    await expect(done).resolves.toEqual({ ok: true });
    expect(signals[0]!.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('begun while the link was down is sent again beside when the socket is next replaced', async () => {
    link('reconnecting');
    hang(1);
    const done = request('/api/x');
    await sent(1);
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is never sent again on a link that is unchanged, however long the server takes', async () => {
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
    expect(signals[0]!.aborted).toBe(false);
  });

  it('is not sent again by the first greeting of a launch', async () => {
    usePresenceStore.setState({ everConnected: false });
    link('reconnecting');
    hang(1);
    const done = request('/api/x').catch((e: unknown) => e);
    await sent(1);
    link('connected');
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    networkChanged.emit();
    await done;
  });

  it('is sent again while its body is still on the way', async () => {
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
    link('reconnecting');
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
  });

  it('is released by its caller, with every request it has out, and is not sent again', async () => {
    hang(2);
    const stop = new AbortController();
    const done = request('/api/x', { signal: stop.signal }).catch((e: unknown) => e);
    await sent(1);
    link('reconnecting');
    link('connected');
    await sent(2);
    stop.abort(new Error('gone'));
    expect(await done).toEqual(new Error('gone'));
    link('reconnecting');
    link('connected');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('is released at once by a caller that had already let go', async () => {
    hang(1);
    const stop = new AbortController();
    stop.abort(new Error('gone'));
    await expect(request('/api/x', { signal: stop.signal })).rejects.toThrow('gone');
  });

  it('waits for the other request when one of two gets no answer, and is no answer when both do', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return fetchMock.mock.calls.length === 1
        ? new Promise((_r, reject) =>
            setTimeout(() => reject(new TypeError('Failed to fetch')), 20),
          )
        : new Promise((resolve) => setTimeout(() => resolve(answered()), 40));
    });
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
  });

  it('waits for the other request when the first connection dies half way through its body, and fails with the last', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      if (fetchMock.mock.calls.length > 1) {
        return new Promise((resolve) => setTimeout(() => resolve(answered()), 60));
      }
      const body = new ReadableStream({
        start: (c) => void setTimeout(() => c.error(new TypeError('terminated')), 20),
      });
      return Promise.resolve(new Response(body));
    });
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });

    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) })),
      ),
    );
    await expect(request('/api/x')).rejects.toThrow('terminated');
  });

  it('is not answered twice when the request it let go answers anyway', async () => {
    let late!: () => void;
    fetchMock.mockImplementation(() =>
      fetchMock.mock.calls.length === 1
        ? new Promise((resolve) => (late = () => resolve(answered())))
        : Promise.resolve(answered()),
    );
    const done = request('/api/x');
    await sent(1);
    link('reconnecting');
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    late();
    await new Promise((r) => setTimeout(r, 5));
  });

  it('is an answer, whichever request it came on, even a refusal', async () => {
    let n = 0;
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      if (n++ === 0)
        return new Promise((_r, reject) =>
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
        );
      return Promise.resolve(new Response(JSON.stringify({ error: 'nope' }), { status: 500 }));
    });
    const done = request('/api/x').catch((e: unknown) => e);
    await sent(1);
    link('reconnecting');
    link('connected');
    expect(await done).toMatchObject({ status: 500 });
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

describe('a read whose answer is still being read when its caller lets go', () => {
  it('is cancelled mid-stream by the caller, as it was before the watch', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start: (c) =>
              init.signal!.addEventListener('abort', () => c.error(init.signal!.reason)),
          }),
        ),
      ),
    );
    const stop = new AbortController();
    const res = await requestResponse('/api/x', { signal: stop.signal });
    const body = res.text().catch((e: unknown) => e);
    stop.abort(new Error('hung up'));
    expect(await body).toEqual(new Error('hung up'));
  });

  it('does not leave a listener on a long-lived signal once the body is read', async () => {
    fetchMock.mockResolvedValue(answered());
    const stop = new AbortController();
    const add = vi.spyOn(stop.signal, 'addEventListener');
    const remove = vi.spyOn(stop.signal, 'removeEventListener');
    await request('/api/x', { signal: stop.signal });
    expect(remove.mock.calls.length).toBe(add.mock.calls.length);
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
