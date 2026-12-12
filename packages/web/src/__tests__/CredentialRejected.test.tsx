// A credential the server REJECTS must not trap the app (spec/10 § Surface).
//
// The boot gate only asked whether a credential was PRESENT. After an account
// was re-created, every surface still held a token for the old account: the gate
// saw a string, rendered the whole shell, and every request 401'd — the error
// bar blinking forever with no route back to sign-in, because the sign-in screen
// only appears when NO credential is stored.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PairingScreen } from '../components/PairingScreen.js';
import { RENEWAL_PROTOCOL } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';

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
    ['surface revoked', 'Signed out. This device was removed from your linked devices.'],
    ['session expired', 'Signed out. Its sign-in ran out and could not be renewed.'],
    ['no account', 'Signed out. Patch was reset on your computer.'],
    ['invalid credential', 'Signed out. Patch on your computer no longer recognises it.'],
    ['unauthenticated', 'Signed out. Patch refused its sign-in.'],
  ])('the sign-in screen says why it was signed out: %s', (reason, said) => {
    render(<PairingScreen onPaired={() => {}} rejectedReason={reason} />);
    expect(screen.getByTestId('pairing-signed-out')).toHaveTextContent(said);
  });

  it('a first-ever sign-in shows no signed-out notice', () => {
    render(<PairingScreen onPaired={() => {}} />);
    expect(screen.queryByTestId('pairing-signed-out')).toBeNull();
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
    const { PatchWs } = await import('../api/ws.js');
    const sockets: Array<{
      close: () => void;
      listeners: Record<string, Array<(e: unknown) => void>>;
    }> = [];
    class FakeWS {
      static OPEN = 1;
      readyState = 1;
      listeners: Record<string, Array<(e: unknown) => void>> = {};
      constructor() {
        sockets.push(this as never);
      }
      send(): void {}
      close(): void {}
      addEventListener(n: string, cb: (e: unknown) => void): void {
        (this.listeners[n] ??= []).push(cb);
      }
      removeEventListener(): void {}
      emit(n: string, e: unknown): void {
        for (const cb of this.listeners[n] ?? []) cb(e);
      }
    }
    vi.stubGlobal('WebSocket', FakeWS);

    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    const sock = sockets[sockets.length - 1] as unknown as FakeWS;
    sock.emit('open', {});
    const before = sockets.length;
    sock.emit('close', { code: 4401, reason: 'invalid credential' });

    expect(heard).toEqual(['invalid credential']);
    // And it stops dialling: a refusal is terminal.
    await new Promise((r) => setTimeout(r, 1200));
    expect(sockets.length).toBe(before);
  });
});

// The rule the phone follows, shared from @patch/wire (verdictOfFrame /
// verdictOfClose): web and desktop treated every 4401 as a sign-out.
describe('a 4401 that is not a refusal', () => {
  const jwt = (claims: object): string =>
    `e30.${btoa(JSON.stringify({ surface_id: 'w', ...claims })).replace(/=+$/, '')}.sig`;
  const KEYLESS = jwt({});
  const KEYLESS_RENEWED = jwt({ n: 2 });
  type Listener = (e: unknown) => void;
  class FakeWS {
    static OPEN = 1;
    static all: FakeWS[] = [];
    readyState = 1;
    sent: string[] = [];
    listeners: Record<string, Listener[]> = {};
    constructor() {
      FakeWS.all.push(this);
    }
    send(d: string): void {
      this.sent.push(d);
    }
    close(): void {}
    addEventListener(n: string, cb: Listener): void {
      (this.listeners[n] ??= []).push(cb);
    }
    removeEventListener(): void {}
    emit(n: string, e: unknown): void {
      for (const cb of this.listeners[n] ?? []) cb(e);
    }
    receive(frame: object): void {
      this.emit('message', { data: JSON.stringify(frame) });
    }
  }

  let heard: string[];
  const onRejected = (e: Event): void => {
    heard.push((e as CustomEvent<string>).detail);
  };

  // The real renewal flow (lib/renewCredential.ts, @patch/wire), with the server's two answers stubbed.
  let renew: ReturnType<typeof vi.fn>;
  let bind: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    FakeWS.all = [];
    heard = [];
    useUiStore.setState({ errors: [] });
    const { api } = await import('../api/rest.js');
    renew = vi.fn(async () => ({ credential: KEYLESS_RENEWED }));
    bind = vi.fn(async () => ({ credential: KEYLESS_RENEWED }));
    vi.spyOn(api, 'renewCredential').mockImplementation(renew as never);
    vi.spyOn(api, 'registerDeviceKey').mockImplementation(bind as never);
    vi.stubGlobal('WebSocket', FakeWS);
    window.addEventListener('patch:credential-rejected', onRejected);
    localStorage.setItem('patch.credential.v1', KEYLESS);
  });
  afterEach(() => {
    window.removeEventListener('patch:credential-rejected', onRejected);
  });

  async function connect() {
    const { PatchWs } = await import('../api/ws.js');
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    const sock = FakeWS.all[FakeWS.all.length - 1]!;
    sock.emit('open', {});
    return { ws, sock };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('renews an expired credential, keeps the session and dials again', async () => {
    const { ws, sock } = await connect();
    const before = FakeWS.all.length;
    sock.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: RENEWAL_PROTOCOL,
    });
    sock.emit('close', { code: 4401, reason: 'credential expired' });
    await settle();
    expect(renew).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('patch.credential.v1')).toBe(KEYLESS_RENEWED);
    expect(heard).toEqual([]);
    expect(FakeWS.all.length).toBe(before + 1);
    ws.close();
  });

  it('signs out, saying the session ran out, when the server will not renew it', async () => {
    const { ApiError } = await import('../api/rest.js');
    renew.mockRejectedValue(new ApiError(403, 'not renewable', { error: 'not renewable' }));
    const { ws, sock } = await connect();
    sock.receive({
      type: 'auth.expired',
      reason: 'credential expired',
      protocol: RENEWAL_PROTOCOL,
    });
    sock.emit('close', { code: 4401, reason: 'credential expired' });
    await settle();
    expect(heard).toEqual(['session expired']);
    ws.close();
  });

  it('keeps the session and dials again after a server error checking the hello', async () => {
    vi.useFakeTimers();
    try {
      const { ws, sock } = await connect();
      const before = FakeWS.all.length;
      sock.emit('close', { code: 4401, reason: 'auth error' });
      expect(heard).toEqual([]);
      expect(renew).not.toHaveBeenCalled();
      expect(usePresenceStore.getState().connection).toBe('reconnecting');
      vi.advanceTimersByTime(5_000);
      expect(FakeWS.all.length).toBeGreaterThan(before);
      ws.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the session and says the server needs updating when it is too old to renew', async () => {
    const { ws, sock } = await connect();
    sock.receive({ type: 'auth.expired', reason: 'credential expired' });
    sock.emit('close', { code: 4401, reason: 'credential expired' });
    await settle();
    expect(renew).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
    const said = useUiStore.getState().errors;
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ message: 'Server out of date' });
    expect(said[0]!.detail).toMatch(/too old to renew.*stays signed in/);
    ws.close();
  });

  // Sign-in by approval, a desktop join and a local credential carry no key this device holds.
  it("binds a keyless credential to this device's key once greeted by a server that can", async () => {
    const { devicePublicKey } = await import('../lib/deviceKey.js');
    const { ws, sock } = await connect();
    sock.receive({
      type: 'auth.ok',
      accountId: 'a',
      surfaceId: 'w',
      hosts: [],
      protocol: RENEWAL_PROTOCOL,
    });
    await settle();
    expect(bind).toHaveBeenCalledTimes(1);
    expect((bind.mock.calls[0] as [{ publicKey: string }])[0].publicKey).toBe(devicePublicKey());
    expect(localStorage.getItem('patch.credential.v1')).toBe(KEYLESS_RENEWED);
    ws.close();
  });

  it('does not ask a server too old to take a key', async () => {
    const { ws, sock } = await connect();
    sock.receive({ type: 'auth.ok', accountId: 'a', surfaceId: 'w', hosts: [], protocol: 11 });
    await settle();
    expect(bind).not.toHaveBeenCalled();
    ws.close();
  });

  it.each(['revoked', 'invalid credential', 'no account', ''])(
    'still signs out on 4401 %j',
    async (reason) => {
      const { ws, sock } = await connect();
      sock.emit('close', { code: 4401, reason });
      expect(heard).toEqual([reason === '' ? 'invalid credential' : reason]);
      ws.close();
    },
  );
});
