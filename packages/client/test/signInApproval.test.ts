// The approval flow every signed-in surface shares (spec/10 § Sign-in by
// approval): Allow reveals the code, the new device signing in closes it with
// "<device> is signed in", and anything else that ends the request closes it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SIGNED_IN_SHOWN_MS,
  approvalView,
  requestsLackingContext,
  useSignInStore,
  type SignInApi,
  type SignInRequestRow,
} from '../src/stores/signInStore.js';
import { signInApi } from '../src/rest/endpoints/auth.js';
import { ApiError } from '../src/rest/request.js';

const row = (id: string, expiresAt = 10_000, extra: Partial<SignInRequestRow> = {}) => ({
  id,
  label: `Chrome ${id}`,
  expiresAt,
  ...extra,
});

class Gone extends Error {}

function api(over: Partial<SignInApi> = {}): SignInApi {
  return {
    signInPending: vi.fn(async () => ({ requests: [] })),
    signInApprove: vi.fn(async (id: string) => ({ code: '482913', label: `Chrome ${id}` })),
    signInDeny: vi.fn(async () => ({ ok: true })),
    isGone: (e) => e instanceof Gone,
    ...over,
  };
}

const s = () => useSignInStore.getState();

describe('sign-in approval', () => {
  beforeEach(() => s().reset());
  afterEach(() => vi.useRealTimers());

  it('shows the request still in time, then nothing', () => {
    s().replace([row('old', 5), row('a', 100)], 0);
    expect(approvalView(s(), 10)).toEqual({ kind: 'request', request: row('a', 100) });
    expect(approvalView(s(), 200)).toBeNull();
  });

  it('shows the newest request ahead of one abandoned earlier', () => {
    s().replace([row('abandoned', 100), row('new', 160), row('middle', 130)], 0);
    expect(approvalView(s(), 10)).toEqual({ kind: 'request', request: row('new', 160) });
  });

  it('Allow reveals the code until the request runs out', async () => {
    s().replace([row('a', 100)], 0);
    await s().allow(api(), row('a', 100));
    expect(s().requests).toEqual([]);
    expect(approvalView(s(), 50)).toEqual({
      kind: 'code',
      shown: { id: 'a', label: 'Chrome a', code: '482913', expiresAt: 100 },
    });
    expect(approvalView(s(), 100)).toBeNull();
    expect(s().busy).toBe(false);
  });

  it('the device signing in shows it, then closes by itself', async () => {
    vi.useFakeTimers();
    await s().allow(api(), row('a'));
    s().resolved('a', 'approved');
    expect(approvalView(s(), 0)?.kind).toBe('code');
    s().resolved('a', 'signed-in');
    expect(approvalView(s(), 0)).toEqual({ kind: 'signed-in', label: 'Chrome a' });
    vi.advanceTimersByTime(SIGNED_IN_SHOWN_MS);
    expect(approvalView(s(), 0)).toBeNull();
  });

  it('a second sign-in restarts the moment it shows', async () => {
    vi.useFakeTimers();
    await s().allow(api(), row('a'));
    s().resolved('a', 'signed-in');
    vi.advanceTimersByTime(SIGNED_IN_SHOWN_MS - 100);
    await s().allow(api(), row('b'));
    s().resolved('b', 'signed-in');
    vi.advanceTimersByTime(SIGNED_IN_SHOWN_MS - 100);
    expect(s().signedIn).toBe('Chrome b');
    vi.advanceTimersByTime(100);
    expect(s().signedIn).toBeNull();
  });

  it.each(['denied', 'expired', 'superseded'] as const)('%s closes the code', async (outcome) => {
    await s().allow(api(), row('a'));
    s().resolved('a', outcome);
    expect(approvalView(s(), 0)).toBeNull();
  });

  it('an older server (no outcome) or another request leaves the code up', async () => {
    await s().allow(api(), row('a'));
    s().add(row('b'));
    s().resolved('a', undefined);
    s().resolved('b', 'signed-in');
    expect(approvalView(s(), 0)?.kind).toBe('code');
    expect(s().requests).toEqual([]);
  });

  it('resolved with nothing showing just drops the request', () => {
    s().add(row('a'));
    s().resolved('a', 'denied');
    expect(s().requests).toEqual([]);
  });

  it('Deny turns it away', async () => {
    const a = api();
    s().add(row('a'));
    await s().deny(a, 'a');
    expect(a.signInDeny).toHaveBeenCalledWith('a');
    expect(s().requests).toEqual([]);
  });

  it('a request already gone is dropped and the list read again', async () => {
    const a = api({
      signInApprove: vi.fn(async () => {
        throw new Gone('gone');
      }),
      signInPending: vi.fn(async () => ({ requests: [row('b')] })),
    });
    s().add(row('a'));
    await s().allow(a, row('a'));
    expect(s().requests).toEqual([row('b')]);
    expect(s().error).toBeNull();
  });

  it('any other failure is said, and can be dismissed', async () => {
    const a = api({
      signInDeny: vi.fn(async () => {
        throw new Error('server down');
      }),
    });
    s().add(row('a'));
    await s().deny(a, 'a');
    expect(s().error).toBe('server down');
    expect(s().requests).toEqual([row('a')]);
    s().dismissError();
    expect(s().error).toBeNull();
  });

  it('Cancel withdraws the approval', async () => {
    const a = api();
    await s().allow(a, row('a'));
    await s().cancel(a);
    expect(a.signInDeny).toHaveBeenCalledWith('a');
    expect(s().shown).toBeNull();
  });

  it('Cancel with nothing showing does nothing', async () => {
    const a = api();
    await s().cancel(a);
    expect(a.signInDeny).not.toHaveBeenCalled();
  });

  it('Cancel on a request already gone just closes it', async () => {
    const a = api({
      signInDeny: vi.fn(async () => {
        throw new Gone('gone');
      }),
    });
    await s().allow(a, row('a'));
    await s().cancel(a);
    expect(s().shown).toBeNull();
    expect(s().error).toBeNull();
  });

  it('Cancel that fails says so and keeps the code', async () => {
    const a = api({
      signInDeny: vi.fn(async () => {
        throw new Error('offline');
      }),
    });
    await s().allow(a, row('a'));
    await s().cancel(a);
    expect(s().error).toBe('offline');
    expect(s().shown?.id).toBe('a');
    expect(s().busy).toBe(false);
  });

  it('a failed refresh is logged, not shown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().refresh(
      api({
        signInPending: vi.fn(async () => {
          throw new Error('unreachable');
        }),
      }),
    );
    expect(log).toHaveBeenCalledWith('Could not check for sign-in requests: unreachable');
    expect(s().error).toBeNull();
    log.mockRestore();
  });

  it('reset clears a pending "signed in" close', async () => {
    vi.useFakeTimers();
    await s().allow(api(), row('a'));
    s().resolved('a', 'signed-in');
    s().reset();
    expect(s().signedIn).toBeNull();
    vi.advanceTimersByTime(SIGNED_IN_SHOWN_MS);
    expect(s().signedIn).toBeNull();
  });

  it('names the requests whose context has not loaded', () => {
    expect(
      requestsLackingContext([
        row('a'),
        row('b', 1, { context: { relation: 'same-network', requestedAt: 0 } }),
        row('c'),
      ]),
    ).toBe('a,c');
  });
});

describe('signInApi', () => {
  it('reads only a 404 as gone', () => {
    expect(signInApi.isGone(new ApiError(404, 'gone', {}))).toBe(true);
    expect(signInApi.isGone(new ApiError(500, 'down', {}))).toBe(false);
    expect(signInApi.isGone(new Error('x'))).toBe(false);
  });
});
