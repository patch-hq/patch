// The credential link pairs a phone without a scanned code. The form the test
// kit documents (design/_kit/phone/README.md) is read from that file, so the
// kit's steps cannot drift from what the app accepts.
//
// A link is checked with its server before anything changes: a used link
// (its surface revoked when the phone paired again) used to replace the working
// pairing with a dead one and leave the phone signed out. Now it says the link
// was used, and the phone stays on the pairing it had.

import { usePresenceStore } from '@patch/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { __clearAllMmkv } from './stubs/mmkv';
import { __getLastAlert } from './stubs/react-native';
import { loadCredential, saveCredential } from '../src/lib/credential';
import { clearRoute, getRoute, setRoute } from '../src/config';
import {
  LINK_CHECK_TIMEOUT_MS,
  openCredentialLink,
  parseCredentialLink,
} from '../src/lib/credentialLink';
import { useUiStore } from '../src/stores/uiStore';
import { resetWs } from '../src/api/ws';
import { createMobileConnection } from '../src/connection';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';

const boot = vi.hoisted(() => ({ bootstrap: vi.fn(async () => undefined), teardown: vi.fn() }));
vi.mock('../src/lib/bootstrap', () => boot);

import { redirectSystemPath } from '../app/+native-intent';

const KIT = readFileSync(join(__dirname, '../../../design/_kit/phone/README.md'), 'utf8');

/** The kit's link, with its placeholder filled in. */
function documentedLink(credential: string): string {
  const m = /`(patch:\/\/[^`]*credential=<credential>[^`]*)`/.exec(KIT);
  if (!m?.[1]) throw new Error('design/_kit/phone/README.md no longer documents a credential link');
  return m[1].replace('<credential>', credential);
}

/** Open a credential link from the system and say yes to the question it asks. */
function pairFrom(path: string, initial: boolean): string | null {
  const route = redirectSystemPath({ path, initial });
  __getLastAlert()!
    .buttons!.find((b) => b.text === 'Pair')!
    .onPress?.();
  return route;
}

/** Let the check's promise chain run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** The server answers the check's hello with `frames`, then closes as given. */
async function serverAnswers(frames: object[], close?: [number, string]): Promise<FakeWebSocket> {
  const sock = FakeWebSocket.last();
  sock.emitOpen();
  for (const f of frames) sock.emitMessage(JSON.stringify(f));
  if (close) sock.emitClose(close[0], close[1]);
  await settle();
  return sock;
}

function toasts(): Array<{ message: string; detail?: string }> {
  return useUiStore.getState().errors.map((e) => ({ message: e.message, detail: e.detail }));
}

beforeEach(() => {
  // Only a test build takes a credential link (src/lib/testLinks.ts; pairLinkAttack.test.ts has the release).
  vi.stubEnv('EXPO_PUBLIC_PATCH_TEST_LINKS', 'on');
  __clearAllMmkv();
  clearRoute();
  vi.clearAllMocks();
  installFakeWebSocket();
  useUiStore.setState({ errors: [], conditions: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetWs();
  restoreWebSocket();
  FakeWebSocket.reset();
  vi.useRealTimers();
});

describe('credential link', () => {
  it('the documented link is checked with the server it names, with its own credential', async () => {
    expect(pairFrom(documentedLink('a.b.c'), true)).toBe('/');
    const sock = FakeWebSocket.last();
    expect(sock.url).toBe('ws://10.0.2.2:23000/ws');
    sock.emitOpen();
    const hello = JSON.parse(sock.sent[0] as string) as { type: string; auth: string };
    expect(hello).toMatchObject({ type: 'hello', clientType: 'surface-mobile', auth: 'a.b.c' });
    // Nothing is adopted until the server has answered.
    expect(loadCredential()).toBeNull();
    expect(getRoute()).toBeNull();
    sock.emitClose(1000, '');
    await settle();
  });

  it('an accepted link pairs and starts the app on it', async () => {
    expect(pairFrom(documentedLink('d.e.f'), false)).toBeNull();
    const sock = await serverAnswers([{ type: 'auth.ok' }]);
    expect(loadCredential()).toBe('d.e.f');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    expect(boot.teardown).toHaveBeenCalledTimes(1);
    expect(boot.bootstrap).toHaveBeenCalledTimes(1);
    expect(sock.close).toHaveBeenCalled();
    expect(toasts()).toEqual([]);
  });

  it('a used link says so and leaves the working pairing alone', async () => {
    saveCredential('working.cred.x');
    setRoute({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    pairFrom(documentedLink('used.cred.y'), false);
    await serverAnswers([{ type: 'auth.revoked', reason: 'surface revoked' }], [4401, 'revoked']);
    expect(toasts()).toEqual([
      { message: 'Pairing link already used', detail: 'Make a new one on your computer.' },
    ]);
    expect(loadCredential()).toBe('working.cred.x');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    expect(boot.teardown).not.toHaveBeenCalled();
    expect(boot.bootstrap).not.toHaveBeenCalled();
  });

  it('says so again each time the same used link is opened', async () => {
    for (let i = 0; i < 2; i++) {
      pairFrom(documentedLink('used.cred.y'), false);
      await serverAnswers([{ type: 'auth.revoked', reason: 'surface revoked' }]);
      expect(toasts().map((t) => t.message)).toEqual(['Pairing link already used']);
      useUiStore.getState().dismissError(useUiStore.getState().errors[0]!.id);
    }
  });

  it('a bare 4401 refuses the link too, naming why', async () => {
    pairFrom(documentedLink('bad.cred.z'), true);
    await serverAnswers([], [4401, 'invalid credential']);
    expect(toasts()).toEqual([
      {
        message: 'Pairing link refused',
        detail: 'invalid credential. Make a new one on your computer.',
      },
    ]);
    expect(loadCredential()).toBeNull();
  });

  it('an expired link says so and changes nothing', async () => {
    saveCredential('working.cred.x');
    setRoute({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    pairFrom(documentedLink('old.cred.y'), false);
    await serverAnswers(
      [{ type: 'auth.expired', reason: 'credential expired' }],
      [4401, 'credential expired'],
    );
    expect(toasts()).toEqual([
      { message: 'Pairing link expired', detail: 'Make a new one on your computer.' },
    ]);
    expect(loadCredential()).toBe('working.cred.x');
    expect(boot.bootstrap).not.toHaveBeenCalled();
  });

  it('a server error while checking says to try again, and changes nothing', async () => {
    saveCredential('working.cred.x');
    setRoute({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    pairFrom(documentedLink('a.b.c'), false);
    await serverAnswers([], [4401, 'auth error']);
    expect(toasts()).toEqual([{ message: 'Couldn’t check link', detail: 'Try the link again.' }]);
    expect(loadCredential()).toBe('working.cred.x');
  });

  it('a server that cannot be reached says the link was not checked, and changes nothing', async () => {
    saveCredential('working.cred.x');
    setRoute({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    pairFrom(documentedLink('a.b.c'), false);
    FakeWebSocket.last().emitClose(1006, '');
    await settle();
    expect(toasts()).toEqual([
      {
        message: 'Couldn’t check link',
        detail: 'http://10.0.2.2:23000 closed the connection (1006)',
      },
    ]);
    expect(loadCredential()).toBe('working.cred.x');
  });

  it('a server that never answers is reported, not waited on for ever', async () => {
    vi.useFakeTimers();
    pairFrom(documentedLink('a.b.c'), false);
    FakeWebSocket.last().emitOpen();
    vi.advanceTimersByTime(LINK_CHECK_TIMEOUT_MS);
    await settle();
    expect(toasts().map((t) => t.message)).toEqual(['Couldn’t check link']);
    expect(loadCredential()).toBeNull();
  });

  it('a link whose host is not pair is not a credential link', () => {
    for (const url of ['patch://x?credential=a.b.c', 'patch://?credential=a.b.c'])
      expect(parseCredentialLink(url)).toBeNull();
  });

  it('a link that names no server is checked against the server the phone already uses', async () => {
    setRoute({ kind: 'direct', url: 'https://home.test' });
    const done = openCredentialLink('patch://pair?credential=a.b.c', () => undefined);
    expect(FakeWebSocket.last().url).toBe('wss://home.test/ws');
    await serverAnswers([{ type: 'auth.ok' }]);
    expect(await done).toBe(true);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://home.test' });
    expect(loadCredential()).toBe('a.b.c');
  });

  it('a link that names no server, on a phone that has none, says so', async () => {
    expect(await openCredentialLink('patch://pair?credential=a.b.c', () => undefined)).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(toasts().map((t) => t.message)).toEqual(['Couldn’t check link']);
  });

  it('asks before pairing, naming the server; nothing is checked until Pair is tapped', () => {
    expect(redirectSystemPath({ path: documentedLink('a.b.c'), initial: false })).toBeNull();
    expect(__getLastAlert()?.message).toContain('http://10.0.2.2:23000');
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('Cancel leaves the pairing the phone has and does nothing else', () => {
    saveCredential('held.cred.x');
    setRoute({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    redirectSystemPath({ path: documentedLink('new.cred.y'), initial: false });
    __getLastAlert()!
      .buttons!.find((b) => b.text === 'Cancel')!
      .onPress?.();
    expect(loadCredential()).toBe('held.cred.x');
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(toasts()).toEqual([]);
  });

  it('hands the router only a route from the allow-list', () => {
    expect(redirectSystemPath({ path: 'patch://chats/c1', initial: true })).toBe('/chats/c1');
    for (const path of ['patch:///call?chat=c1', 'patch://voice-note?chat=c1']) {
      expect(redirectSystemPath({ path, initial: false })).toBe('/chats/c1');
    }
    expect(loadCredential()).toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(toasts()).toEqual([]);
  });

  it('opens the start, saying nothing, when the app is launched with no link', () => {
    expect(redirectSystemPath({ path: 'patch:///', initial: true })).toBe('/');
    expect(toasts()).toEqual([]);
  });

  it('refuses a link to the terminal, visibly, and opens the start when it launched the app', () => {
    const path = 'patch://hosts/h1/terminal?folder=/tmp&command=id';
    expect(redirectSystemPath({ path, initial: true })).toBe('/');
    expect(toasts().map((t) => t.message)).toEqual(['Couldn’t open page']);
    expect(redirectSystemPath({ path, initial: false })).toBeNull();
    expect(toasts().map((t) => t.message)).toEqual(['Couldn’t open page']);
  });
});

// Checking a good link retires the phone's old surface on the server ("merged
// into the same device"), which reaches the live connection as a refusal —
// before or after the check's own answer. That refusal is the link working,
// not the phone being signed out.
describe('the live connection while a link is checked', () => {
  /** The phone's live connection, on its working credential. */
  function liveConnection(): FakeWebSocket {
    saveCredential('working.cred.x');
    setRoute({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    usePresenceStore.getState().setConnection('connected');
    createMobileConnection().connect();
    const sock = FakeWebSocket.last();
    sock.emitOpen();
    return sock;
  }

  it('a retired old surface is not "signed out" when the link is adopted', async () => {
    const live = liveConnection();
    pairFrom(documentedLink('new.cred.y'), false);
    const check = FakeWebSocket.last();
    live.emitMessage(
      JSON.stringify({ type: 'auth.revoked', reason: 'surface merged into the same device' }),
    );
    live.emitClose(4401, 'surface merged into the same device');
    check.emitOpen();
    check.emitMessage(JSON.stringify({ type: 'auth.ok' }));
    await settle();
    expect(loadCredential()).toBe('new.cred.y');
    expect(toasts()).toEqual([]);
    expect(usePresenceStore.getState().connection).not.toBe('unauthenticated');
    expect(boot.bootstrap).toHaveBeenCalledTimes(1);
  });

  it('a refusal held during a check that fails still signs the phone out', async () => {
    const live = liveConnection();
    pairFrom(documentedLink('used.cred.y'), false);
    const check = FakeWebSocket.last();
    live.emitMessage(JSON.stringify({ type: 'auth.revoked', reason: 'surface revoked' }));
    expect(loadCredential()).toBe('working.cred.x');
    check.emitOpen();
    check.emitMessage(JSON.stringify({ type: 'auth.revoked', reason: 'surface revoked' }));
    await settle();
    expect(toasts().map((t) => t.message)).toEqual(['Pairing link already used']);
    expect(loadCredential()).toBeNull();
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
  });

  it('with no link being checked, a refusal signs the phone out at once', () => {
    const live = liveConnection();
    live.emitMessage(JSON.stringify({ type: 'auth.revoked', reason: 'surface revoked' }));
    expect(loadCredential()).toBeNull();
    expect(toasts().map((t) => t.message)).toEqual([]);
  });
});
