import { usePresenceStore } from '@patch/client';
// Web's own endpoints: sign-in by approval, and the hook check the composer runs before a send.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { api } from '../api/rest.js';
import { clearCredential } from '../lib/credential.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearCredential();
  fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearCredential();
});

describe('sign-in by approval', () => {
  it('asks as a web surface, polls its state and redeems the approval code', async () => {
    await api.signInRequest('Laptop');
    await api.signInState('s1', 'sec');
    await api.signInRedeem('s1', 'sec', '123456');
    expect(
      fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url} ${init.body ?? ''}`),
    ).toEqual([
      expect.stringMatching(
        /^POST .*\/api\/auth\/signin\/request .*"clientType":"surface-web".*"label":"Laptop"/,
      ),
      'GET /api/auth/signin/s1/state ',
      'POST /api/auth/signin/s1/redeem {"secret":"sec","code":"123456"}',
    ]);
    const [, poll] = fetchMock.mock.calls[1]!;
    expect(new Headers(poll.headers as HeadersInit).get('x-signin-secret')).toBe('sec');
  });
});

const enabledList = () => jsonResponse({ hooks: [hookRow({})] }, 200);

const failedNote = (re: RegExp) => ({
  decision: 'advise',
  results: [expect.objectContaining({ status: 'failed', error: expect.stringMatching(re) })],
});

const hookRow = (over: Record<string, unknown>) => ({
  id: 'h1',
  name: 'h',
  when: 'user_message',
  enabled: true,
  ...over,
});

describe('checkHooks skips all work when no user_message hook is enabled', () => {
  it('passes without encoding images or posting a check', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { hooks: [hookRow({ enabled: false }), hookRow({ id: 'h2', when: 'agent_response' })] },
        200,
      ),
    );
    const big = new File([new Uint8Array(5_000_000)], 'shot.png', { type: 'image/png' });
    const res = await api.checkHooks('c1', 'hi', [{ file: big, name: 'shot.png', kind: 'image' }]);
    expect(res).toEqual({ decision: 'pass', results: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/hooks');
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('/check');
  });
});

describe('checkHooks never throws — a failed check sends with a note', () => {
  it.each([502, 503, 504])(
    'holds an HTTP %i proxy page like no answer, then checks',
    async (status) => {
      usePresenceStore.getState().setConnection('reconnecting');
      fetchMock.mockResolvedValueOnce(enabledList());
      fetchMock.mockResolvedValueOnce(new Response('Bad Gateway', { status }));
      fetchMock.mockResolvedValueOnce(jsonResponse({ decision: 'pass', results: [] }, 200));
      const done = api.checkHooks('c1', 'hi');
      await new Promise((r) => setTimeout(r, 30));
      usePresenceStore.getState().setConnection('connected');
      await expect(done).resolves.toMatchObject({ decision: 'pass' });
    },
  );

  it('keeps the server-supplied error for a JSON failure', async () => {
    fetchMock.mockResolvedValueOnce(enabledList());
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'invalid body' }, 400));
    await expect(api.checkHooks('c1', 'hi')).resolves.toEqual(failedNote(/invalid body/));
  });

  it('a request that gets no answer holds until the link is back, then checks', async () => {
    usePresenceStore.getState().setConnection('reconnecting');
    fetchMock.mockResolvedValueOnce(enabledList());
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockResolvedValueOnce(jsonResponse({ decision: 'pass', results: [] }, 200));
    let settled = false;
    const done = api.checkHooks('c1', 'hi').then((r) => ((settled = true), r));
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    usePresenceStore.getState().setConnection('connected');
    await expect(done).resolves.toMatchObject({ decision: 'pass' });
  });

  it('an oversize attachment is skipped, the check still runs and notes it', async () => {
    fetchMock.mockResolvedValueOnce(enabledList());
    fetchMock.mockResolvedValueOnce(jsonResponse({ decision: 'pass', results: [] }, 200));
    const big = new File([new Uint8Array(5_000_000)], 'shot.png', { type: 'image/png' });
    const res = await api.checkHooks('c1', 'hi', [{ file: big, name: 'shot.png', kind: 'image' }]);
    expect(res).toEqual(failedNote(/shot\.png not checked/));
    const body = JSON.parse((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body as string);
    expect(body.images).toBeUndefined();
  });
});

describe('checkHooks timeout', () => {
  it('resolves with a note instead of hanging when the server never answers', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(enabledList());
      fetchMock.mockImplementation(
        (_path: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
          }),
      );
      const p = api.checkHooks('c1', 'hi');
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(p).resolves.toEqual(failedNote(/timed out/i));
    } finally {
      vi.useRealTimers();
    }
  });
});
