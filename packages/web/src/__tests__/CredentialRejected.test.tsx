// A credential the server REJECTS must not trap the app (spec/10 § Surface).
//
// The boot gate only asked whether a credential was PRESENT. After an account
// was re-created, every surface still held a token for the old account: the gate
// saw a string, rendered the whole shell, and every request 401'd — the error
// bar blinking forever with no route back to sign-in, because the sign-in screen
// only appears when NO credential is stored.

import { IDBFactory } from 'fake-indexeddb';
import { usePresenceStore } from '@patch/client';
import { FakeSocket as FakeWS } from '@patch/client/testing';
import { TEST_CREDENTIAL } from './helpers/fakeSocket.js';
import { saveCredential } from '../lib/credential.js';
import { createWebConnection } from '../connection/index.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PairingScreen } from '../components/PairingScreen.js';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';

describe('a rejected credential', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // An old server answers an expired credential with a bare `unauthenticated`,
  // the same as a revoked one. Only the socket can tell them apart, so a REST
  // 401 signs nothing out: the socket's verdict does.
  it('does NOT announce a REST 401: the socket decides whether to sign out', async () => {
    const heard: string[] = [];
    window.addEventListener('patch:credential-rejected', (e) =>
      heard.push((e as CustomEvent<string>).detail),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ error: 'unauthenticated' }), { status: 401 }),
      ),
    );
    const { api } = await import('../api/rest.js');
    await expect(api.me()).rejects.toThrow('unauthenticated');
    expect(heard).toEqual([]);
  });

  // An expired credential is renewed by the socket; a REST call that meets it first must not sign out.
  it('does NOT announce a 401 that says the credential expired when renewal fails', async () => {
    localStorage.setItem(
      'patch.credential.v1',
      `e30.${btoa(JSON.stringify({ surface_id: 'w' })).replace(/=+$/, '')}.sig`,
    );
    const heard: string[] = [];
    window.addEventListener('patch:credential-rejected', () => heard.push('x'));
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ error: 'credential expired' }), { status: 401 }),
      ),
    );
    const { api } = await import('../api/rest.js');
    await expect(api.me()).rejects.toThrow('credential expired');
    expect(heard).toEqual([]);
  });

  // A REST call can meet the expired credential before the socket renews it.
  // It waits for that renewal and asks again, rather than failing with a toast.
  it('renews on a 401 that says the credential expired, and asks again', async () => {
    const fresh = `e30.${btoa(JSON.stringify({ surface_id: 'w', n: 2 })).replace(/=+$/, '')}.sig`;
    localStorage.setItem(
      'patch.credential.v1',
      `e30.${btoa(JSON.stringify({ surface_id: 'w' })).replace(/=+$/, '')}.sig`,
    );
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const auth = new Headers(init.headers).get('authorization') ?? '';
        calls.push(`${url} ${auth.endsWith(fresh) ? 'fresh' : 'old'}`);
        if (url === '/api/auth/renew') return new Response(JSON.stringify({ credential: fresh }));
        if (auth.endsWith(fresh)) return new Response(JSON.stringify({ surfaceId: 'w' }));
        return new Response(JSON.stringify({ error: 'credential expired' }), { status: 401 });
      }),
    );
    const { api } = await import('../api/rest.js');
    await expect(api.me()).resolves.toMatchObject({ surfaceId: 'w' });
    expect(calls).toEqual(['/api/auth/me old', '/api/auth/renew old', '/api/auth/me fresh']);
    expect(localStorage.getItem('patch.credential.v1')).toBe(fresh);
  });

  it('does NOT announce for other failures — only auth invalidates a credential', async () => {
    const heard: string[] = [];
    window.addEventListener('patch:credential-rejected', () => heard.push('x'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })),
    );
    const { api } = await import('../api/rest.js');
    await expect(api.me()).rejects.toThrow();
    expect(heard).toEqual([]);
  });

  it.each([
    ['surface revoked', 'This device was removed'],
    ['surface merged into the same device', 'Replaced by a newer sign\u2011in'],
    ['session expired', 'Sign\u2011in expired'],
    ['no account', 'Patch was reset'],
    ['invalid credential', 'Sign\u2011in not recognised'],
    ['unauthenticated', 'Signed out'],
  ])("the sign-in screen's title says why it was signed out: %s", (reason, said) => {
    render(<PairingScreen onPaired={() => {}} rejectedReason={reason} />);
    expect(screen.getByTestId('pairing-title')).toHaveTextContent(said);
  });

  it('a first-ever sign-in is titled Sign in', () => {
    render(<PairingScreen onPaired={() => {}} />);
    expect(screen.getByTestId('pairing-title')).toHaveTextContent('Sign in');
  });
});

// The socket is where a refusal is decided: a credential refused on the
// WEBSOCKET (hub close 4401 / `auth.revoked`) drops it and shows sign-in. The
// client saw a closed socket, said "reconnecting", and dialled for ever against
// a server that had already refused it. Retrying cannot fix a refusal.
describe('a credential the socket is refused with', () => {
  it('announces the rejection, so the shell drops it and shows sign-in', async () => {
    const heard: string[] = [];
    window.addEventListener('patch:credential-rejected', (e) =>
      heard.push((e as CustomEvent<string>).detail),
    );
    FakeWS.install();
    saveCredential(TEST_CREDENTIAL);

    const ws = createWebConnection();
    ws.connect();
    const sock = FakeWS.last;
    sock.open();
    const before = FakeWS.instances.length;
    sock.close(4401, 'invalid credential');

    expect(heard).toEqual(['invalid credential']);
    // And it stops dialling: a refusal is terminal.
    await new Promise((r) => setTimeout(r, 1200));
    expect(FakeWS.instances.length).toBe(before);
  });
});

// The rule the phone follows, shared from @patch/wire (verdictOfFrame /
// verdictOfClose): web and desktop treated every 4401 as a sign-out.
describe('a 4401 that is not a refusal', () => {
  const jwt = (claims: object): string =>
    `e30.${btoa(JSON.stringify({ surface_id: 'w', ...claims })).replace(/=+$/, '')}.sig`;
  const KEYLESS = jwt({});
  const KEYLESS_RENEWED = jwt({ n: 2 });
  let heard: string[];
  const onRejected = (e: Event): void => {
    heard.push((e as CustomEvent<string>).detail);
  };

  // The real renewal flow (lib/renewCredential.ts, @patch/wire), with the server's two answers stubbed.
  let renew: ReturnType<typeof vi.fn>;
  let bind: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    FakeWS.install();
    vi.stubGlobal('indexedDB', new IDBFactory());
    heard = [];
    useUiStore.setState({ errors: [] });
    const { api } = await import('@patch/client');
    renew = vi.fn(async () => ({ credential: KEYLESS_RENEWED }));
    bind = vi.fn(async () => ({ credential: KEYLESS_RENEWED }));
    vi.spyOn(api, 'renewCredential').mockImplementation(renew as never);
    vi.spyOn(api, 'registerDeviceKey').mockImplementation(bind as never);
    window.addEventListener('patch:credential-rejected', onRejected);
    localStorage.setItem('patch.credential.v1', KEYLESS);
  });
  afterEach(() => {
    window.removeEventListener('patch:credential-rejected', onRejected);
  });

  async function connect() {
    const ws = createWebConnection();
    ws.connect();
    const sock = FakeWS.last;
    sock.open();
    return { ws, sock };
  }
  // Long enough for the device key to be read from its database.
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it('renews an expired credential, keeps the session and dials again', async () => {
    const { ws, sock } = await connect();
    const before = FakeWS.instances.length;
    sock.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: WIRE_PROTOCOL_VERSION,
    });
    sock.close(4401, 'credential expired');
    await settle();
    expect(renew).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('patch.credential.v1')).toBe(KEYLESS_RENEWED);
    expect(heard).toEqual([]);
    expect(FakeWS.instances.length).toBe(before + 1);
    ws.close();
  });

  it('signs out, saying the session ran out, when the server will not renew it', async () => {
    const { ApiError } = await import('../api/rest.js');
    renew.mockRejectedValue(new ApiError(403, 'not renewable', { error: 'not renewable' }));
    const { ws, sock } = await connect();
    sock.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: WIRE_PROTOCOL_VERSION,
    });
    sock.close(4401, 'credential expired');
    await settle();
    expect(heard).toEqual(['session expired']);
    ws.close();
  });

  it('keeps the session and dials again after a server error checking the hello', async () => {
    vi.useFakeTimers();
    try {
      const { ws, sock } = await connect();
      const before = FakeWS.instances.length;
      sock.close(4401, 'auth error');
      expect(heard).toEqual([]);
      expect(renew).not.toHaveBeenCalled();
      expect(usePresenceStore.getState().connection).toBe('reconnecting');
      vi.advanceTimersByTime(5_000);
      expect(FakeWS.instances.length).toBeGreaterThan(before);
      ws.close();
    } finally {
      vi.useRealTimers();
    }
  });

  // Sign-in by approval, a desktop join and a local credential carry no key this device holds.
  it("binds a keyless credential to this device's key once greeted", async () => {
    const { devicePublicKey } = await import('../lib/deviceKey.js');
    const { ws, sock } = await connect();
    sock.receive({
      type: 'auth.ok',
      accountId: 'a',
      surfaceId: 'w',
      hosts: [],
      protocol: WIRE_PROTOCOL_VERSION,
    });
    await settle();
    expect(bind).toHaveBeenCalledTimes(1);
    expect((bind.mock.calls[0] as [{ publicKey: string }])[0].publicKey).toBe(
      await devicePublicKey(),
    );
    expect(localStorage.getItem('patch.credential.v1')).toBe(KEYLESS_RENEWED);
    ws.close();
  });

  it.each(['revoked', 'invalid credential', 'no account', ''])(
    'still signs out on 4401 %j',
    async (reason) => {
      const { ws, sock } = await connect();
      sock.close(4401, reason);
      expect(heard).toEqual([reason === '' ? 'invalid credential' : reason]);
      ws.close();
    },
  );
});
