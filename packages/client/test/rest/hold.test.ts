import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  configureClient,
  request,
  usePresenceStore,
  type CredentialPlatform,
} from '../../src/index.js';
import { isNotReached, linkProven, linkSuspect } from '../../src/rest/hold.js';
import { platformBase } from '../memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  refused: vi.fn(),
};
const answer = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });
const link = (s: 'connected' | 'reconnecting'): void =>
  usePresenceStore.getState().setConnection(s);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  configureClient({ ...platformBase, credential });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  link('connected');
});
afterEach(() => vi.unstubAllGlobals());

describe('isNotReached', () => {
  it.each([
    new TypeError('Network request failed'),
    new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host'),
    new TypeError('Failed to fetch'),
    new Error('The network connection was lost.'),
    new Error('read ECONNRESET'),
  ])('%s has no answer', (e) => expect(isNotReached(e)).toBe(true));

  it.each([502, 503, 504])(
    'a %i with no Patch error body is a proxy saying the server is not there',
    (status) => {
      expect(isNotReached(new ApiError(status, `HTTP ${status}`, null))).toBe(true);
      expect(isNotReached(new ApiError(status, 'bad gateway', '<html>Bad Gateway</html>'))).toBe(
        true,
      );
    },
  );

  it('a Patch error is an answer, on any status', () => {
    expect(isNotReached(new ApiError(503, 'host_offline', { error: 'host_offline' }))).toBe(false);
    expect(isNotReached(new ApiError(500, 'HTTP 500', null))).toBe(false);
    expect(isNotReached(new ApiError(404, 'HTTP 404', null))).toBe(false);
  });

  it('an answer that is not a proxy gap, and any other error, are not', () => {
    expect(isNotReached(new Error('boom'))).toBe(false);
    expect(isNotReached(null)).toBe(false);
  });
});

describe('a proxy gap', () => {
  it('holds a 503 page until the link returns, then asks again', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('<html>503</html>', { status: 503 }))
      .mockResolvedValueOnce(answer({ ok: true }));
    link('reconnecting');
    const done = request('/api/x');
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
  });

  it('rejects a Patch JSON 503 at once', async () => {
    fetchMock.mockResolvedValueOnce(answer({ error: 'host_offline' }, 503));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 503, code: 'host_offline' });
  });
});

describe('a request with no answer', () => {
  it('while the socket reads connected, asks the link to prove itself, and goes again when it does', async () => {
    const suspect = vi.fn(() => link('reconnecting'));
    const off = linkSuspect.subscribe(suspect);
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(answer({ ok: true }));
    const done = request('/api/x');
    await new Promise((r) => setTimeout(r, 10));
    expect(suspect).toHaveBeenCalledOnce();
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    off();
  });

  it('fails to the caller, without going again, when the link proves to be working', async () => {
    const off = linkSuspect.subscribe(() => linkProven.emit());
    fetchMock.mockResolvedValue(new Response('<html>504</html>', { status: 504 }));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 504 });
    expect(fetchMock).toHaveBeenCalledOnce();
    off();
  });

  it('holds until the link comes back, then goes again, and the caller sees no failure', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(answer({ ok: true }));
    link('reconnecting');
    const done = request('/api/x');
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    usePresenceStore.getState().setConnection('connecting');
    await new Promise((r) => setTimeout(r, 5));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is released by its own signal, not by the clock', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    link('reconnecting');
    const stop = new AbortController();
    const done = request('/api/x', { signal: stop.signal });
    await new Promise((r) => setTimeout(r, 10));
    stop.abort(new Error('not sent within an hour'));
    await expect(done).rejects.toThrow('not sent within an hour');
  });

  it("goes again on the link's return when it carries a signal that never aborts", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(answer({ ok: true }));
    link('reconnecting');
    const done = request('/api/x', { signal: new AbortController().signal });
    await new Promise((r) => setTimeout(r, 10));
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
  });

  it('a signal already aborted ends the hold at once', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    link('reconnecting');
    const stop = new AbortController();
    stop.abort(new Error('gone'));
    await expect(request('/api/x', { signal: stop.signal })).rejects.toThrow();
  });

  it('is still an error when the server answers with one', async () => {
    fetchMock.mockResolvedValue(answer({ error: 'nope' }, 500));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
