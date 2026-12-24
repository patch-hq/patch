import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CLOSE_REASONS, CLOSE_AUTH_FAILED, MIN_SERVER_PROTOCOL } from '@patch/wire';
import { registerPresenceEvents, usePresenceStore } from '../../src/index.js';
import { credentialRenewal } from '../../src/lib/renewal.js';
import { INITIAL_BACKOFF_MS } from '../../src/connection/reconnect.js';
import { FakeSocket } from '../../src/testing/fakeSocket.js';
import { harness, type Harness } from './support.js';

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  usePresenceStore.getState().setConnection('connecting');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renewingHarness(): Harness {
  const h = harness();
  const keys = {
    loadCredential: () => h.credential.value,
    saveCredential: (c: string) => void (h.credential.value = c),
    devicePublicKey: () => 'key',
    sign: () => 'sig',
  };
  h.platform.credential.renew = credentialRenewal(keys).renew;
  registerPresenceEvents(h.conn);
  return h;
}

const expire = (socket: FakeSocket): void => {
  socket.receive({
    type: 'auth.expired',
    reason: AUTH_CLOSE_REASONS.expired,
    protocol: MIN_SERVER_PROTOCOL,
  });
  socket.close(CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.expired);
};

describe('renewing the credential on a link that loses the network', () => {
  it('a first try with no network is tried again on the redial, and the surface connects', async () => {
    const h = renewingHarness();
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ credential: 'fresh' })));
    expire(h.greeted());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.states.at(-1)).toBe('reconnecting');

    await vi.advanceTimersByTimeAsync(INITIAL_BACKOFF_MS);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.open();
    expire(FakeSocket.last);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(h.credential.value).toBe('fresh');
    expect(FakeSocket.instances).toHaveLength(3);
  });

  it('a renewal that never answers ends at its own ceiling and the redial carries on', async () => {
    const h = renewingHarness();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))),
        ),
    );
    expire(h.greeted());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances.length).toBeGreaterThan(1);
  });
});
