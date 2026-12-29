import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  ApiError,
  configureClient,
  request,
  usePresenceStore,
  type CredentialPlatform,
} from '../../src/index.js';
import {
  isNotReached,
  linkProven,
  linkSuspect,
  noAnswer,
  untilConnected,
} from '../../src/rest/hold.js';
import { platformBase } from '../memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  sign: () => null,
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

describe('which failures are no answer', () => {
  const reached = async (rejection: unknown): Promise<boolean> => {
    fetchMock.mockRejectedValueOnce(rejection).mockResolvedValueOnce(answer({ ok: true }));
    link('reconnecting');
    const done = request('/api/x');
    await new Promise((r) => setTimeout(r, 5));
    const held = fetchMock.mock.calls.length === 1;
    link('connected');
    await done.catch(() => undefined);
    return held && fetchMock.mock.calls.length === 2;
  };

  it.each([
    new TypeError('Network request failed'),
    new TypeError('Network request timed out'),
    new TypeError('fetch failed: java.net.SocketTimeoutException: timeout'),
    new TypeError('Failed to fetch'),
    new Error('something no list of wordings has'),
  ])('a fetch that rejects with %s is held, whatever it says', async (e) =>
    expect(await reached(e)).toBe(true),
  );

  it.each([502, 503, 504])(
    'a %i with no Patch error body is a proxy saying the server is not there',
    (status) => {
      expect(isNotReached(noAnswer(new ApiError(status, `HTTP ${status}`, null)))).toBe(true);
    },
  );

  it('a Patch error is an answer, on any status', async () => {
    fetchMock.mockResolvedValueOnce(answer({ error: 'host_offline' }, 503));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 503, code: 'host_offline' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('a caller that aborts is not held', async () => {
    const stop = new AbortController();
    fetchMock.mockImplementation(() => {
      stop.abort();
      return Promise.reject(new DOMException('aborted', 'AbortError'));
    });
    link('reconnecting');
    await expect(request('/api/x', { signal: stop.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("a request that ran out its own ceiling got no answer: it goes once more, then is the caller's", async () => {
    const off = linkSuspect.subscribe(() => linkProven.emit());
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))),
        ),
    );
    await expect(request('/api/x', { timeoutMs: 20 })).rejects.toThrow('no answer within');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    off();
  });

  it('a bad request is held only while the link is down, and fails once the link answers', async () => {
    const off = linkSuspect.subscribe(() => linkProven.emit());
    fetchMock.mockRejectedValue(new TypeError('Invalid URL'));
    await expect(request('/api/x')).rejects.toThrow('Invalid URL');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    off();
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

  it('goes once more when the link proves to be working, and fails to the caller if that is lost too', async () => {
    const off = linkSuspect.subscribe(() => linkProven.emit());
    fetchMock.mockImplementation(async () => new Response('<html>504</html>', { status: 504 }));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 504 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    off();
  });

  it('is not failed by a frame that left the server before the link broke', async () => {
    // The old link's last frame reads as proof; the request sent on it is lost, and only then is the loss seen.
    const suspicions = vi.fn();
    const off = linkSuspect.subscribe(() => {
      suspicions();
      if (suspicions.mock.calls.length === 1) linkProven.emit();
      else link('reconnecting');
    });
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(answer({ ok: true }));
    const done = request('/api/x');
    await vi.waitFor(() => expect(suspicions).toHaveBeenCalledTimes(2));
    link('connected');
    await expect(done).resolves.toEqual({ ok: true });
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

  it('is not sent again for a POST that may have gone through, and says it got no answer', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    link('reconnecting');
    const done = request('/api/x', { method: 'POST', body: {} });
    await expect(done).rejects.toSatisfy(isNotReached);
    link('connected');
    await new Promise((r) => setTimeout(r, 5));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is sent again for a POST that says repeating it is safe, and for a PUT, PATCH or DELETE', async () => {
    for (const init of [
      { method: 'POST', repeatable: true },
      { method: 'PUT' },
      { method: 'PATCH' },
      { method: 'DELETE' },
    ]) {
      fetchMock.mockReset();
      fetchMock
        .mockRejectedValueOnce(new TypeError('Network request failed'))
        .mockResolvedValueOnce(answer({ ok: true }));
      link('reconnecting');
      const done = request('/api/x', init);
      await new Promise((r) => setTimeout(r, 5));
      link('connected');
      await expect(done).resolves.toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });

  it('sends a pad create again under the id it chose, so a pad that was made is not made twice', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(answer({ id: 'p' }));
    link('reconnecting');
    const done = api.createPad({ name: 'My Pad!', device: 'desktop', chatId: 'c1' });
    await new Promise((r) => setTimeout(r, 5));
    link('connected');
    await done;
    const ids = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body as string).id as string);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^my-pad-[a-z0-9]+$/);
    expect(ids[1]).toBe(ids[0]);
  });

  it('names a pad with no words in its name just by its own characters', async () => {
    fetchMock.mockResolvedValueOnce(answer({ id: 'p' }));
    await api.createPad({ name: '!!!', device: 'phone', chatId: 'c1' });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string).id).toMatch(/^pad-[a-z0-9]+$/);
  });

  it('sends a voice note again only when it carries its localId', async () => {
    const audio = { name: 'a.wav', source: new Blob(['x']) };
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    link('reconnecting');
    await expect(api.voiceNote('c1', audio)).rejects.toSatisfy(isNotReached);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockReset();
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(answer({ ok: true, transcript: 't', text: 't' }));
    const done = api.voiceNote('c1', audio, '', 'note-1');
    await new Promise((r) => setTimeout(r, 5));
    link('connected');
    await done;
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
    await expect(request('/api/x', { method: 'POST', signal: stop.signal })).rejects.toThrow();
  });

  it('a caller that has already given up does not wait for the link', async () => {
    link('reconnecting');
    const gone = AbortSignal.abort(new Error('gone'));
    await expect(untilConnected(gone)).rejects.toThrow('gone');
  });

  it('a caller that has already given up does not wait for the link', async () => {
    link('reconnecting');
    const gone = AbortSignal.abort(new Error('gone'));
    await expect(untilConnected(gone)).rejects.toThrow('gone');
  });

  it('is still an error when the server answers with one', async () => {
    fetchMock.mockResolvedValue(answer({ error: 'nope' }, 500));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
