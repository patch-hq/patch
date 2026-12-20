// A credential the server REJECTS is not a connection problem (spec/10 § Surface,
// spec/12 § Surface connection state model).
//
// The phone treated it as one: the hub closes 4401 on a bad credential, the
// client saw a closed socket, set `reconnecting`, and retried for ever. The app
// sat there saying it was trying to connect while the server had already
// refused it — leaving the user to work out for themselves that the answer was
// to link the device again. Retrying cannot fix a refusal.
//
// So a 4401 (or an `auth.revoked` frame) ends the session: stop dialling, drop
// the dead credential, say what happened, and put the app back at pairing.

import { usePresenceStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Connection } from '@patch/client';
import { resetWs } from '../src/api/ws';
import { createMobileConnection } from '../src/connection';
import { saveCredential, loadCredential, clearCredential } from '../src/lib/credential';
import { mobileCredentialPlatform } from '../src/lib/restPlatform';
import { useUiStore } from '../src/stores/uiStore';
import { RENEWAL_PROTOCOL } from '@patch/wire';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';

// Renewal is its own module (renewCredential.test.ts); here only its outcome matters.
const renewal = vi.hoisted(() => ({
  next: { kind: 'renewed' } as
    | { kind: 'renewed' }
    | { kind: 'refused'; reason: string }
    | { kind: 'failed'; reason: string },
  calls: 0,
  keyFor: [] as (number | undefined)[],
}));
beforeEach(() => {
  vi.spyOn(mobileCredentialPlatform, 'ensureDeviceKey').mockImplementation(async (protocol) => {
    renewal.keyFor.push(protocol);
    return false;
  });
  vi.spyOn(mobileCredentialPlatform, 'renew').mockImplementation(async () => {
    renewal.calls++;
    if (renewal.next.kind === 'renewed') saveCredential('renewed.b.c');
    return renewal.next;
  });
  renewal.next = { kind: 'renewed' };
  renewal.calls = 0;
  renewal.keyFor = [];
  useUiStore.setState({ errors: [] });
  installFakeWebSocket();
  vi.useFakeTimers();
  saveCredential('a.b.c');
  usePresenceStore.getState().setConnection('connecting');
  usePresenceStore.getState().setAuthRejected(null);
});

afterEach(() => {
  resetWs();
  restoreWebSocket();
  FakeWebSocket.reset();
  vi.useRealTimers();
  clearCredential();
});

function connect(): Connection {
  const ws = createMobileConnection();
  ws.connect();
  FakeWebSocket.last().emitOpen();
  return ws;
}

describe('a credential the server rejects', () => {
  it('stops dialling — a refusal is not something a retry can fix', () => {
    connect();
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitClose(4401, 'invalid credential');

    // Well past every backoff step.
    vi.advanceTimersByTime(120_000);
    expect(FakeWebSocket.instances.length).toBe(before);
  });

  it('says it is signed out, not "reconnecting"', () => {
    connect();
    FakeWebSocket.last().emitClose(4401, 'invalid credential');
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
    expect(usePresenceStore.getState().authRejected).toBe('invalid credential');
  });

  it('drops the dead credential so the app returns to pairing', () => {
    connect();
    FakeWebSocket.last().emitClose(4401, 'invalid credential');
    expect(loadCredential()).toBeNull();
  });

  it('does the same for an auth.revoked frame, without waiting for the close', () => {
    connect();
    FakeWebSocket.last().emitMessage(
      JSON.stringify({ type: 'auth.revoked', reason: 'surface revoked' }),
    );
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
    expect(usePresenceStore.getState().authRejected).toBe('surface revoked');
    expect(loadCredential()).toBeNull();
  });

  it('keeps retrying an ORDINARY drop — that IS what a retry fixes', () => {
    connect();
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitClose(1006, '');
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    vi.advanceTimersByTime(5_000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(before);
    expect(loadCredential()).not.toBeNull();
  });

  it('leaves an EXPIRED session alone — it aged out, it was not refused', () => {
    // spec/10: expiry is transient and must not wipe the credential or force
    // a re-pair.
    connect();
    FakeWebSocket.last().emitMessage(
      JSON.stringify({ type: 'auth.expired', reason: 'credential expired' }),
    );
    expect(usePresenceStore.getState().connection).not.toBe('unauthenticated');
    expect(loadCredential()).not.toBeNull();
  });
});

// The 4401s that are not refusals (wire AUTH_CLOSE_REASONS). The server closes
// 4401 'credential expired' after `auth.expired`, and 4401 'auth error' when it
// failed checking the hello. Both read as refusals once, and wiped the pairing.
describe('a 4401 that is not a revocation', () => {
  it('renews an expired credential, keeps the pairing and dials again with the new one', async () => {
    connect();
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'auth.expired',
        reason: 'credential expired',
        protocol: RENEWAL_PROTOCOL,
      }),
    );
    FakeWebSocket.last().emitClose(4401, 'credential expired');
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewal.calls).toBe(1);
    expect(loadCredential()).toBe('renewed.b.c');
    expect(FakeWebSocket.instances.length).toBe(before + 1);
    expect(usePresenceStore.getState().authRejected).toBeNull();
  });

  it('reads the close reason alone when no auth.expired frame came first', async () => {
    connect();
    FakeWebSocket.last().emitClose(4401, 'credential expired');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewal.calls).toBe(1);
    expect(usePresenceStore.getState().connection).not.toBe('unauthenticated');
  });

  it('signs out, saying the session ran out, when the server will not renew it', async () => {
    renewal.next = { kind: 'refused', reason: 'not renewable' };
    connect();
    FakeWebSocket.last().emitClose(4401, 'credential expired');
    await vi.advanceTimersByTimeAsync(0);
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
    expect(usePresenceStore.getState().authRejected).toBe('session expired');
    expect(loadCredential()).toBeNull();
    // Said once, on the pairing screen it lands on, not again in a toast.
    expect(useUiStore.getState().errors.map((e) => e.message)).not.toContain('Signed out');
  });

  // A phone that updates before its server. Renewal used to 404 and sign it out.
  it('keeps the pairing and says the server needs updating when it is too old to renew', async () => {
    connect();
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitMessage(
      JSON.stringify({ type: 'auth.expired', reason: 'credential expired' }),
    );
    FakeWebSocket.last().emitClose(4401, 'credential expired');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewal.calls).toBe(0);
    expect(loadCredential()).toBe('a.b.c');
    expect(usePresenceStore.getState().authRejected).toBeNull();
    expect(usePresenceStore.getState().connection).toBe('offline');
    const said = useUiStore.getState().errors.map((e) => [e.message, e.detail]);
    expect(said).toHaveLength(1);
    expect(said[0]![0]).toBe('Server out of date');
    expect(said[0]![1]).toMatch(
      /too old to renew this phone's sign-in\. Update the Patch server; the phone stays signed in/,
    );
    // It dials again, slowly, so an updated server is picked up.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances.length).toBe(before + 1);
  });

  it("asks to bind its device key on every greeting, with the server's protocol", () => {
    connect();
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'auth.ok',
        accountId: 'a',
        surfaceId: 's',
        hosts: [],
        protocol: RENEWAL_PROTOCOL,
      }),
    );
    expect(renewal.keyFor).toEqual([RENEWAL_PROTOCOL]);
  });

  it('keeps the pairing and tries again when the renewal gets no answer', async () => {
    renewal.next = { kind: 'failed', reason: 'Network request failed' };
    connect();
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitClose(4401, 'credential expired');
    await vi.advanceTimersByTimeAsync(0);
    expect(loadCredential()).toBe('a.b.c');
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(before);
  });

  it('keeps the pairing and dials again after a server error checking the hello', () => {
    connect();
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitClose(4401, 'auth error');
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    expect(loadCredential()).toBe('a.b.c');
    expect(renewal.calls).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(before);
  });

  it.each(['revoked', 'surface revoked', 'invalid credential', 'no account', 'missing auth', ''])(
    'still signs out on 4401 %j',
    (reason) => {
      connect();
      FakeWebSocket.last().emitClose(4401, reason);
      expect(usePresenceStore.getState().connection).toBe('unauthenticated');
      expect(loadCredential()).toBeNull();
    },
  );
});

// The OTHER way a surface ends up unauthenticated, and the one that leaves no
// trace on the server at all: it has no credential to send.
//
// `openOnce` THREW here — "no credential — pair this surface first" — with a
// comment saying the caller should redirect to pairing. No caller did.
// `bootstrap()` calls `connect()` as fire-and-forget, so the throw went nowhere,
// no socket was ever opened, and the app sat on its connecting/reconnecting
// treatment for ever while the server never heard from it. Nothing on the wire
// to diagnose, because nothing ever went out.
describe('a surface with no credential at all', () => {
  beforeEach(() => {
    clearCredential();
  });

  it('says it is not linked instead of throwing into nowhere', () => {
    const ws = createMobileConnection();
    expect(() => ws.connect()).not.toThrow();
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
    expect(usePresenceStore.getState().authRejected).toMatch(/link/i);
  });

  it('opens no socket — there is nothing to send', () => {
    const ws = createMobileConnection();
    ws.connect();
    expect(FakeWebSocket.instances.length).toBe(0);
  });

  it('does not sit there retrying something that cannot work', () => {
    const ws = createMobileConnection();
    ws.connect();
    vi.advanceTimersByTime(120_000);
    expect(FakeWebSocket.instances.length).toBe(0);
  });
});
