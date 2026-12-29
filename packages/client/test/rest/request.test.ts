import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED } from '@patch/wire';
import {
  api,
  ApiError,
  configureClient,
  isHostOffline,
  request,
  requestResponse,
  requestUnrenewed,
  uploadAttachmentTo,
  usePresenceStore,
  type CredentialPlatform,
  type RenewOutcome,
} from '../../src/index.js';
import { platformBase } from '../memory.js';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers });
const EXPIRED = { error: 'credential expired' };

let fetchMock: ReturnType<typeof vi.fn>;
let held: string | null;
let renewal: RenewOutcome;
let credential: CredentialPlatform;

beforeEach(() => {
  held = 'old';
  renewal = { kind: 'renewed' };
  credential = {
    load: () => held,
    renew: vi.fn(async () => {
      if (renewal.kind === 'renewed') held = 'new';
      return renewal;
    }),
    ensureDeviceKey: async () => true,
    sign: () => null,
    refused: vi.fn(),
  };
  configureClient({ ...platformBase, credential });
  fetchMock = vi.fn(async () => json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const lastInit = (): RequestInit => fetchMock.mock.calls.at(-1)![1] as RequestInit;
const sent = (name: string): string | null => (lastInit().headers as Headers).get(name);

describe('what a request carries', () => {
  it('addresses the path through the surface and sends the bearer credential', async () => {
    await request('/api/x');
    expect(fetchMock.mock.calls[0]![0]).toBe('https://patch.test/api/x');
    expect(sent('authorization')).toBe('Bearer old');
    expect(lastInit().method).toBe('GET');
    expect(lastInit().body).toBeNull();
    expect(sent('content-type')).toBeNull();
  });

  it('sends no authorization when there is no credential', async () => {
    held = null;
    await request('/api/x');
    expect(sent('authorization')).toBeNull();
  });

  it('sends a body as JSON, and the signal and method it was given', async () => {
    const signal = new AbortController().signal;
    await request('/api/x', { method: 'PUT', body: { a: 1 }, signal });
    expect(sent('content-type')).toBe('application/json');
    expect(lastInit()).toMatchObject({ method: 'PUT', body: '{"a":1}', signal });
  });

  it('lets a request outlive the page when asked', async () => {
    await request('/api/x', { method: 'PUT', body: {}, keepalive: true });
    expect(lastInit().keepalive).toBe(true);
    await request('/api/x');
    expect(lastInit()).not.toHaveProperty('keepalive');
    const body = { path: '/a', content: 'c', baseVersion: 'v' };
    await api.hostFileWrite('h', body, { keepalive: true });
    expect(lastInit().keepalive).toBe(true);
    await api.hostFileWrite('h', body);
    expect(lastInit()).not.toHaveProperty('keepalive');
  });

  it('sends a form through the surface, with the headers it asks for', async () => {
    const multipart = vi.fn(async () => ({ body: new FormData(), headers: { 'x-form': '1' } }));
    configureClient({ ...platformBase, credential, rest: { ...platformBase.rest, multipart } });
    const audio = { field: 'audio', name: 'a.wav', source: new Blob(['x']) };
    await request('/api/x', { method: 'POST', form: { fields: { k: 'v' }, parts: [audio] } });
    expect(multipart).toHaveBeenCalledWith({ k: 'v' }, [audio]);
    expect(sent('x-form')).toBe('1');
    await request('/api/x', { method: 'POST', form: { parts: [audio] } });
    expect(multipart).toHaveBeenLastCalledWith({}, [audio]);
  });

  it('reads a streamed answer through the surface’s streaming fetch', async () => {
    const streamFetch = vi.fn(async () => json({ s: 1 }));
    configureClient({ ...platformBase, credential, rest: { ...platformBase.rest, streamFetch } });
    expect(await request('/api/x', { stream: true })).toEqual({ s: 1 });
    expect(streamFetch).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('what comes back', () => {
  it('is the parsed JSON, null for an empty body, and the text when it is not JSON', async () => {
    expect(await request('/api/x')).toEqual({ ok: true });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await request('/api/x')).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response('not json'));
    expect(await request('/api/x')).toBe('not json');
  });

  it('is the unread response for a caller that wants bytes', async () => {
    fetchMock.mockResolvedValueOnce(new Response('raw'));
    expect(await (await requestResponse('/api/x')).text()).toBe('raw');
  });
});

describe('a refused request', () => {
  const failure = async (res: Response): Promise<ApiError> => {
    fetchMock.mockResolvedValueOnce(res);
    return request('/api/x').then(
      () => expect.unreachable(),
      (e: unknown) => e as ApiError,
    );
  };

  it('is an ApiError naming the code, with the status, body and Retry-After', async () => {
    const err = await failure(json({ error: 'nope', x: 1 }, 409, { 'retry-after': '7' }));
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, message: 'nope', retryAfter: '7' });
    expect(err.body).toEqual({ error: 'nope', x: 1 });
  });

  it('exposes the code and the detail apart from the message', async () => {
    const withDetail = await failure(json({ error: 'internal', message: 'disk full' }, 500));
    expect([withDetail.code, withDetail.detail]).toEqual(['internal', 'disk full']);
    const bare = await failure(new Response('', { status: 500 }));
    expect([bare.code, bare.detail]).toEqual(['HTTP 500', null]);
  });

  it('names only the status when the body says nothing', async () => {
    expect((await failure(new Response('', { status: 500 }))).message).toBe('HTTP 500');
    expect((await failure(new Response('plain', { status: 500 }))).message).toBe('HTTP 500');
    expect((await failure(json({ message: 'm' }, 400))).message).toBe('HTTP 400: m');
  });

  it('carries the host’s detail after the code, or alone for the codes that are whole sentences', async () => {
    expect((await failure(json({ error: 'internal', message: 'disk full' }, 500))).message).toBe(
      'internal: disk full',
    );
    for (const error of [
      'voice_key_missing',
      'transcription_failed',
      'unsupported_format',
      'manager_home',
      'manager_folder',
    ]) {
      expect((await failure(json({ error, message: 'Add a key in Settings' }, 400))).message).toBe(
        'Add a key in Settings',
      );
    }
    expect((await failure(json({ error: 'manager_home' }, 400))).message).toBe('manager_home');
  });

  it('is a host offline only when the server says so', () => {
    expect(isHostOffline(new ApiError(502, 'x', { error: 'host_offline' }))).toBe(true);
    expect(isHostOffline(new ApiError(502, 'x', { error: 'other' }))).toBe(false);
    expect(isHostOffline(new ApiError(502, 'x', 'text'))).toBe(false);
    expect(isHostOffline(new ApiError(502, 'x', null))).toBe(false);
    expect(isHostOffline(new Error('host_offline'))).toBe(false);
  });
});

describe('an expired credential', () => {
  const expiredOnce = (): void => void fetchMock.mockResolvedValueOnce(json(EXPIRED, 401));

  it('is renewed once and the call asked again with the new one', async () => {
    expiredOnce();
    expect(await request('/api/x')).toEqual({ ok: true });
    expect(credential.renew).toHaveBeenCalledOnce();
    expect(sent('authorization')).toBe('Bearer new');
  });

  it('is not renewed again when another call already renewed it', async () => {
    fetchMock.mockImplementationOnce(async () => {
      held = 'newer';
      return json(EXPIRED, 401);
    });
    await request('/api/x');
    expect(credential.renew).not.toHaveBeenCalled();
    expect(sent('authorization')).toBe('Bearer newer');
  });

  it('signs out when the server refuses the renewal, and the call fails as it was', async () => {
    renewal = { kind: 'refused', reason: 'revoked' };
    expiredOnce();
    await expect(request('/api/x')).rejects.toMatchObject({ status: 401 });
    expect(credential.refused).toHaveBeenCalledWith(SESSION_EXPIRED, { neverLinked: false });
  });

  it('is left to the socket when the renewal only failed: the call waits for the link, then asks again', async () => {
    renewal = { kind: 'failed', reason: 'offline' };
    usePresenceStore.setState({ connection: 'reconnecting' });
    expiredOnce();
    const done = request('/api/x');
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    usePresenceStore.setState({ connection: 'connected' });
    expect(await done).toEqual({ ok: true });
    expect(credential.refused).not.toHaveBeenCalled();
  });

  it('is the call’s own 401 when the link is up and the renewal only failed', async () => {
    renewal = { kind: 'failed', reason: 'server error' };
    usePresenceStore.setState({ connection: 'connected' });
    fetchMock.mockImplementation(async () => json(EXPIRED, 401));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 401 });
    expect(credential.refused).not.toHaveBeenCalled();
  });

  it('is not renewed by the call that renews it', async () => {
    expiredOnce();
    await expect(requestUnrenewed('/api/auth/renew')).rejects.toMatchObject({ status: 401 });
    expect(credential.renew).not.toHaveBeenCalled();
    expect(await requestUnrenewed('/api/auth/renew')).toEqual({ ok: true });
  });

  it('is the only 401 that renews', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'surface revoked' }, 401));
    await expect(request('/api/x')).rejects.toMatchObject({ status: 401 });
    expect(credential.renew).not.toHaveBeenCalled();
  });
});

class FakeXhr {
  upload: { onprogress?: (e: { loaded: number; total: number }) => void } = {};
  headers: Record<string, string> = {};
  aborted = false;
  status = 0;
  responseText = '';
  responseType = '';
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  open(): void {}
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  getAllResponseHeaders(): string {
    return 'content-type: application/json\r\n';
  }
  send(): void {}
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
  answer(status: number, text: string): void {
    this.status = status;
    this.responseText = text;
    this.onload?.();
  }
}

describe('uploadAttachmentTo', () => {
  const file = { name: 'a.png', source: new Blob(['a']) };

  it('posts the original, and the downscaled copy when there is one', async () => {
    const multipart = vi.fn(async () => ({ body: new FormData(), headers: {} }));
    configureClient({ ...platformBase, credential, rest: { ...platformBase.rest, multipart } });
    await uploadAttachmentTo('/api/up', file);
    expect(multipart).toHaveBeenLastCalledWith({}, [{ field: 'file', ...file }]);
    const model = { name: 'small.png', source: new Blob(['s']) };
    await uploadAttachmentTo('/api/up', { ...file, model });
    expect(multipart).toHaveBeenLastCalledWith({}, [
      { field: 'file', ...file },
      { field: 'model', ...model },
    ]);
  });

  it('sends the file key as a field, and reports how much has gone', async () => {
    const multipart = vi.fn(async () => ({ body: new FormData(), headers: { 'x-h': '1' } }));
    configureClient({ ...platformBase, credential, rest: { ...platformBase.rest, multipart } });
    const xhrs: FakeXhr[] = [];
    vi.stubGlobal('XMLHttpRequest', function () {
      const x = new FakeXhr();
      xhrs.push(x);
      return x;
    });
    const fractions: number[] = [];
    const done = uploadAttachmentTo(
      '/api/up',
      { ...file, key: 'k1', forMessage: true },
      undefined,
      (f) => fractions.push(f),
    );
    await vi.waitFor(() => expect(xhrs).toHaveLength(1));
    expect(multipart).toHaveBeenLastCalledWith({ key: 'k1', for: 'message' }, [
      { field: 'file', ...file },
    ]);
    xhrs[0]!.upload.onprogress!({ loaded: 25, total: 100 });
    xhrs[0]!.upload.onprogress!({ loaded: 100, total: 100 });
    xhrs[0]!.upload.onprogress!({ loaded: 0, total: 0 });
    xhrs[0]!.answer(200, '{"ok":true}');
    expect(await done).toEqual({ ok: true });
    expect(fractions).toEqual([0.25, 1, 1]);
    expect(xhrs[0]!.headers).toMatchObject({ 'x-h': '1' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts its minute from the last byte moved, not from the start', async () => {
    vi.useFakeTimers();
    const xhrs: FakeXhr[] = [];
    vi.stubGlobal('XMLHttpRequest', function () {
      const x = new FakeXhr();
      xhrs.push(x);
      return x;
    });
    const done = uploadAttachmentTo('/api/up', file, undefined, () => {}).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(50_000);
      xhrs[0]!.upload.onprogress!({ loaded: i, total: 10 });
    }
    xhrs[0]!.answer(200, '{"ok":true}');
    expect(await done).toEqual({ ok: true });
    const stalled = uploadAttachmentTo('/api/up', file, undefined, () => {}).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await stalled).toEqual(new Error('no answer within 60s'));
    expect(xhrs[1]!.aborted).toBe(true);
  });

  it('treats a transfer that errors as no answer, and an empty answer as an empty body', async () => {
    const xhrs: FakeXhr[] = [];
    vi.stubGlobal('XMLHttpRequest', function () {
      const x = new FakeXhr();
      xhrs.push(x);
      return x;
    });
    const progress = vi.fn();
    usePresenceStore.setState({ connection: 'connected' });
    const lost = requestUnrenewed('/api/x', {
      onProgress: progress,
      signal: new AbortController().signal,
    }).catch((e: unknown) => e);
    await vi.waitFor(() => expect(xhrs).toHaveLength(1));
    xhrs[0]!.upload.onprogress!({ loaded: 0, total: 0 });
    xhrs[0]!.onerror!();
    expect(await lost).toMatchObject({
      message: expect.stringContaining('Network request failed'),
    });
    const empty = requestUnrenewed('/api/x', { onProgress: progress });
    await vi.waitFor(() => expect(xhrs).toHaveLength(2));
    xhrs[1]!.answer(204, '');
    expect(await empty).toBeNull();
    const stopped = new AbortController();
    const ended = requestUnrenewed('/api/x', {
      onProgress: progress,
      signal: stopped.signal,
    }).catch((e: unknown) => e);
    await vi.waitFor(() => expect(xhrs).toHaveLength(3));
    stopped.abort(new Error('stopped'));
    expect(await ended).toEqual(new Error('stopped'));
    const unsignalled = requestUnrenewed('/api/x', { onProgress: progress }).catch(
      (e: unknown) => e,
    );
    await vi.waitFor(() => expect(xhrs).toHaveLength(4));
    xhrs[3]!.abort();
    expect(await unsignalled).toBeInstanceOf(Error);
  });

  it('goes by fetch, saying nothing of its progress, where XMLHttpRequest does not reach the server', async () => {
    const xhr = vi.fn();
    vi.stubGlobal('XMLHttpRequest', xhr);
    configureClient({
      ...platformBase,
      rest: { ...platformBase.rest, reportsUploads: () => false },
    });
    fetchMock.mockResolvedValueOnce(json({ ok: true }));
    const progress = vi.fn();
    await uploadAttachmentTo('/api/up', file, undefined, progress);
    expect(xhr).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(progress).not.toHaveBeenCalled();
  });

  it('reports a failed transfer as no answer, and a refusal as itself', async () => {
    const xhrs: FakeXhr[] = [];
    vi.stubGlobal('XMLHttpRequest', function () {
      const x = new FakeXhr();
      xhrs.push(x);
      return x;
    });
    const refused = uploadAttachmentTo('/api/up', file, undefined, () => {}).catch(
      (e: unknown) => e,
    );
    await vi.waitFor(() => expect(xhrs).toHaveLength(1));
    xhrs[0]!.answer(413, '{"error":"too_large"}');
    expect(await refused).toMatchObject({ status: 413, message: 'too_large' });
  });

  it('fails visibly when nothing answers in a minute', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const done = uploadAttachmentTo('/api/up', file).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toEqual(new Error('no answer within 60s'));
  });

  it('waits out a lost link for longer than a minute, then uploads', async () => {
    vi.useFakeTimers();
    usePresenceStore.setState({ connection: 'offline' });
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    const done = uploadAttachmentTo('/api/up', { ...file, key: 'k1' });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    usePresenceStore.setState({ connection: 'connected' });
    expect(await done).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is not sent again with no answer when it has no key, which is what would make it the same file', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(uploadAttachmentTo('/api/up', file)).rejects.toThrow('Network request failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits for an offline host, and uploads once that host is back', async () => {
    const host = (online: boolean) =>
      usePresenceStore.setState({ hosts: { h1: { hostId: 'h1', online } } as never });
    host(false);
    fetchMock.mockResolvedValueOnce(json({ error: 'host_offline', hostId: 'h1' }, 503));
    const done = uploadAttachmentTo('/api/up', file, new AbortController().signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    usePresenceStore.setState({ connection: 'connected' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    host(true);
    expect(await done).toEqual({ ok: true });
  });

  it('fails when a host it can see online is called offline, rather than asking again and again', async () => {
    usePresenceStore.setState({ hosts: { h1: { hostId: 'h1', online: true } } as never });
    fetchMock.mockResolvedValue(json({ error: 'host_offline', hostId: 'h1' }, 503));
    await expect(
      uploadAttachmentTo('/api/up', file, new AbortController().signal),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up a wait for an offline host when told to, and does not upload when it returns', async () => {
    const host = (online: boolean) =>
      usePresenceStore.setState({ hosts: { h1: { hostId: 'h1', online } } as never });
    host(false);
    fetchMock.mockResolvedValue(json({ error: 'host_offline', hostId: 'h1' }, 503));
    const wait = new AbortController();
    const done = uploadAttachmentTo('/api/up', file, wait.signal).catch((e: unknown) => e);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    wait.abort();
    expect(await done).toBe(wait.signal.reason);
    host(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is told at once that the host is offline when it could not end the wait', async () => {
    fetchMock.mockResolvedValue(json({ error: 'host_offline', hostId: 'h1' }, 503));
    await expect(uploadAttachmentTo('/api/up', file)).rejects.toMatchObject({ status: 503 });
  });

  it('passes on any other failure as it was', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'too big' }, 413));
    await expect(uploadAttachmentTo('/api/up', file)).rejects.toMatchObject({ status: 413 });
  });
});
