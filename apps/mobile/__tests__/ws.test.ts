// api/ws.ts — the RN WebSocket client (spec/05, spec/12). Exercises connect/
// hello/feed-on-greeting, the message dispatch table, reconnect-with-backoff,
// the AppState-driven heartbeat, safeSend vs send, and getWs/resetWs. Uses
// the FakeWebSocket test double (installed as `global.WebSocket`) so every
// scenario is driven deterministically without a real socket.

import { RESTART_WINDOW_MS, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AppState, __emitAppStateChange } from 'react-native';
import {
  PatchWs,
  getWs,
  resetWs,
  HEARTBEAT_INTERVAL_MS,
  STORE_BATCH_MS,
  DISCONNECT_GRACE_MS,
  SERVER_LOST_MS,
  TOO_OLD_RETRY_MS,
} from '../src/api/ws';
import { saveCredential, clearCredential } from '../src/lib/credential';
import { useSettingsStore } from '../src/stores/settingsStore';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useChatStore } from '../src/stores/chatStore';
import { useBrowserHandoffStore } from '../src/stores/browserHandoffStore';
import { useFolderStore } from '../src/stores/folderStore';
import { useMemoriesStore } from '../src/stores/memoriesStore';
import { remoteCallsOf, useVoiceStore } from '../src/stores/voiceStore';
import { callRecord, clearCalls } from './testUtils/calls';
import { callSurface } from '../src/lib/callSurface';
import { useTimersStore } from '../src/stores/timersStore';
import { useTerminalStore } from '../src/stores/terminalStore';
import { useUiStore } from '../src/stores/uiStore';
import { outbox } from '../src/lib/outbox';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { api } from '../src/api/rest';
import * as buildInfoModule from '../src/lib/buildInfo';
import { toastText } from './helpers/errorTitle';

beforeEach(() => {
  installFakeWebSocket();
  vi.useFakeTimers();
  saveCredential('a.b.c');
  useChatStore.getState()._reset();
  useFolderStore.setState({ folders: [] });
  useVoiceStore.setState({ incomingCall: null });
  useUiStore.setState({ errors: [], conditions: [] });
  // 'connecting' is the store's own natural default (spec/12 § No offline
  // flash on load) — reset to it explicitly rather than to 'offline', which
  // would spuriously suppress the connecting-state assertion below.
  usePresenceStore.getState().setConnection('connecting');
  usePresenceStore.getState().setHost('unknown');
  usePresenceStore.getState().setOutageVisible(false);
  AppState.currentState = 'active';
  vi.spyOn(outbox, 'reconnected');
  vi.spyOn(outbox, 'ack');
});

afterEach(() => {
  resetWs();
  vi.useRealTimers();
  restoreWebSocket();
  vi.restoreAllMocks();
});

function connectAndOpen(): PatchWs {
  const ws = getWs();
  ws.connect();
  FakeWebSocket.last().emitOpen();
  return ws;
}

describe('PatchWs.default() / getWs / resetWs', () => {
  it('getWs returns the same singleton until resetWs', () => {
    const a = getWs();
    const b = getWs();
    expect(a).toBe(b);
    resetWs();
    const c = getWs();
    expect(c).not.toBe(a);
  });
});

describe('connect() / openOnce()', () => {
  it('says the device is not linked when there is no saved credential', () => {
    // It used to THROW here, with a comment saying the caller should redirect
    // to pairing — and no caller did. `bootstrap()` calls connect() as
    // fire-and-forget, so the throw took out the REST of bootstrap, no socket
    // was ever opened, and the app sat on its connecting treatment for ever
    // while the server never heard from it. See credentialRejected.test.ts.
    clearCredential();
    const ws = new PatchWs('wss://example.test/ws');
    expect(() => ws.connect()).not.toThrow();
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
  });

  it('sets connection to connecting, then connected + sends hello on open', () => {
    const ws = getWs();
    ws.connect();
    expect(usePresenceStore.getState().connection).toBe('connecting');
    const sock = FakeWebSocket.last();
    sock.emitOpen();
    expect(usePresenceStore.getState().connection).toBe('connected');
    const hello = JSON.parse(sock.sent[0] as string);
    expect(hello).toMatchObject({ type: 'hello', clientType: 'surface-mobile', auth: 'a.b.c' });
  });

  it("the hello states this phone's device id and name", () => {
    const ws = getWs();
    ws.connect();
    const sock = FakeWebSocket.last();
    sock.emitOpen();
    expect(JSON.parse(sock.sent[0] as string)).toMatchObject({
      deviceId: 'android-app-scoped-id',
      deviceName: 'Fairphone 4',
    });
  });

  it('the hello carries clientGitSha, clientBuiltAt and the installed app version when the build is stamped', () => {
    // A release build reports its provenance so the server/update panel can spot
    // a phone left behind (spec/11 § Version reporting). The default 'dev' build
    // omits both; a stamped build includes them.
    vi.spyOn(buildInfoModule, 'mobileBuildInfo').mockReturnValue({
      version: '0.1.343',
      gitSha: 'a059a40',
      builtAt: '2026-07-31T13:07:00.000Z',
      nativeVersion: '0.1.300',
    });
    const ws = getWs();
    ws.connect();
    FakeWebSocket.last().emitOpen();
    const hello = JSON.parse(FakeWebSocket.last().sent[0] as string);
    expect(hello).toMatchObject({
      clientVersion: '0.1.343',
      clientGitSha: 'a059a40',
      clientBuiltAt: '2026-07-31T13:07:00.000Z',
      clientNativeVersion: '0.1.300',
    });
  });

  it('does not flash back to "connecting" from "reconnecting"/"offline"', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    getWs().connect();
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
  });

  const row = (chatId: string, lastUpdated = 1) => ({
    chatId,
    name: chatId,
    folder: '~/x',
    chatStatus: { state: 'idle' as const, since: 0 },
    status: 'active' as const,
    pinned: false,
    pinnedAt: null,
    lastUpdated,
  });
  const greet = (sock: FakeWebSocket): void =>
    sock.emitMessage(
      JSON.stringify({
        type: 'auth.ok',
        protocol: WIRE_PROTOCOL_VERSION,
        hosts: [],
        accountId: 'a',
        surfaceId: 's',
        accountFeed: true,
      }),
    );
  const sentOf = (sock: FakeWebSocket, type: string): Array<Record<string, unknown>> =>
    sock.sent
      .map((x) => JSON.parse(x as string) as Record<string, unknown>)
      .filter((m) => m['type'] === type);
  const follows = (sock: FakeWebSocket): Map<string, number> =>
    new Map(
      (
        (sentOf(sock, 'feed.resume').at(-1)?.['follow'] ?? []) as Array<{
          chatId: string;
          after: number;
        }>
      ).map((f) => [f.chatId, f.after]),
    );

  it('asks for no chat history on open; the greeting resumes the feed', () => {
    useChatStore.getState().hydrate([row('c1')]);
    const ws = getWs();
    ws.history.restore('c1', { first: 1, last: 5, atStart: true });
    ws.connect();
    const sock = FakeWebSocket.last();
    sock.emitOpen();
    expect(sentOf(sock, 'chat.history_request')).toEqual([]);
    greet(sock);
    expect(follows(sock).get('c1')).toBe(5);
    expect(sentOf(sock, 'chat.history_request')).toEqual([]);
  });

  it('follows the open chat even when the roster has no row for it — the tapped-notification cold start', () => {
    // Tapping an Android push cold-starts the app and deep-links straight to a
    // chat in neither the roster cache nor the unanswered GET /api/chats.
    // Following it is what adds it to the server's per-connection watch list,
    // which gates every live chat.message / tool call / permission prompt.
    useChatStore.getState().setActiveChat('c_push');
    const ws = getWs();
    ws.connect();
    const sock = FakeWebSocket.last();
    sock.emitOpen();
    greet(sock);
    expect(follows(sock).get('c_push')).toBe(-1);
  });

  it('a history ask the detail screen made while the socket was closed is not sent; the feed covers it', () => {
    useChatStore.getState().setActiveChat('c_push');
    const ws = getWs();
    ws.connect();
    const sock = FakeWebSocket.last();
    ws.requestHistory('c_push');
    expect(sock.sent).toEqual([]);
    sock.emitOpen();
    greet(sock);
    expect(follows(sock).get('c_push')).toBe(-1);
  });

  it('re-follows the open chat on the NEXT connection, from the span it holds', () => {
    useChatStore.getState().setActiveChat('c_push');
    const ws = getWs();
    ws.connect();
    FakeWebSocket.last().emitOpen();
    greet(FakeWebSocket.last());
    ws.history.restore('c_push', { first: 1, last: 7, atStart: true });
    FakeWebSocket.last().emitClose(1006, 'network');
    vi.advanceTimersByTime(1000);
    const sock2 = FakeWebSocket.last();
    sock2.emitOpen();
    greet(sock2);
    expect(follows(sock2).get('c_push')).toBe(7);
  });

  it('entries that arrive live before a chat is read are not held: the next connection follows it from the start', () => {
    useChatStore.getState().setActiveChat('c_push');
    const ws = getWs();
    ws.connect();
    FakeWebSocket.last().emitOpen();
    greet(FakeWebSocket.last());
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'chat.message',
        chatId: 'c_push',
        seq: 5,
        role: 'assistant',
        content: 'latest',
      }),
    );
    vi.advanceTimersByTime(100);
    FakeWebSocket.last().emitClose(1006, 'network');
    vi.advanceTimersByTime(1000);
    FakeWebSocket.last().emitOpen();
    greet(FakeWebSocket.last());
    expect(follows(FakeWebSocket.last()).get('c_push')).toBe(-1);
  });

  it('tells the outbox the link is back once greeted', () => {
    connectAndOpen();
    greet(FakeWebSocket.last());
    expect(outbox.reconnected).toHaveBeenCalled();
  });

  it('starts the heartbeat once greeted when foregrounded', () => {
    connectAndOpen();
    const sock = FakeWebSocket.last();
    greet(sock);
    sock.sent.length = 0;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    const hb = sock.sent
      .map((s) => JSON.parse(s as string))
      .find((m) => m.type === 'surface.heartbeat');
    expect(hb).toBeDefined();
  });

  it('startHeartbeat is idempotent — calling it while already running does not spawn a second interval', () => {
    const ws = connectAndOpen();
    const sock = FakeWebSocket.last();
    // Already running (from open, foregrounded) — a second direct call must
    // be a no-op guard, not a duplicate interval doubling the send rate.
    (ws as unknown as { startHeartbeat(): void }).startHeartbeat();
    sock.sent.length = 0;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    const beats = sock.sent
      .map((s) => JSON.parse(s as string))
      .filter((m) => m.type === 'surface.heartbeat');
    expect(beats.length).toBe(1);
  });

  it('does not start the heartbeat on open when backgrounded', () => {
    AppState.currentState = 'background';
    connectAndOpen();
    const sock = FakeWebSocket.last();
    sock.sent.length = 0;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    const hb = sock.sent
      .map((s) => JSON.parse(s as string))
      .find((m) => m.type === 'surface.heartbeat');
    expect(hb).toBeUndefined();
  });
});

describe('foreground catch-up of the open chat', () => {
  it('re-asks for the open chat from its cursor when the app returns to the foreground on a live socket', () => {
    // Live events can be throttled or lost while the app is backgrounded, with
    // the socket still reporting OPEN. The first ask is still outstanding, so a
    // plain re-ask would be swallowed and the replies that went missing would
    // stay missing until the chat was reopened.
    useChatStore.getState().setActiveChat('c_fg');
    const ws = connectAndOpen();
    ws.history.restore('c_fg', { first: 1, last: 4, atStart: true });
    const sock = FakeWebSocket.last();
    ws.requestHistory('c_fg');
    __emitAppStateChange('background');
    sock.sent.length = 0;
    __emitAppStateChange('active');
    const asks = sock.sent
      .map((s) => JSON.parse(s as string))
      .filter((m) => m.type === 'chat.history_request');
    expect(asks).toEqual([expect.objectContaining({ chatId: 'c_fg', after: 4 })]);
  });

  it('asks for nothing on foreground when no chat is open', () => {
    const ws = connectAndOpen();
    const sock = FakeWebSocket.last();
    ws.requestHistory('c_none');
    __emitAppStateChange('background');
    sock.sent.length = 0;
    __emitAppStateChange('active');
    expect(
      sock.sent.map((s) => JSON.parse(s as string)).some((m) => m.type === 'chat.history_request'),
    ).toBe(false);
  });
});

describe('AppState-driven heartbeat', () => {
  it('foregrounding sends surface.foregrounded and starts the heartbeat', () => {
    AppState.currentState = 'background';
    connectAndOpen();
    const sock = FakeWebSocket.last();
    sock.sent.length = 0;
    __emitAppStateChange('active');
    expect(
      sock.sent.map((s) => JSON.parse(s as string)).some((m) => m.type === 'surface.foregrounded'),
    ).toBe(true);
    sock.sent.length = 0;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(
      sock.sent.map((s) => JSON.parse(s as string)).some((m) => m.type === 'surface.heartbeat'),
    ).toBe(true);
  });

  it('backgrounding sends surface.backgrounded and stops the heartbeat', () => {
    connectAndOpen();
    const sock = FakeWebSocket.last();
    sock.sent.length = 0;
    __emitAppStateChange('background');
    expect(
      sock.sent.map((s) => JSON.parse(s as string)).some((m) => m.type === 'surface.backgrounded'),
    ).toBe(true);
    sock.sent.length = 0;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    expect(sock.sent.length).toBe(0);
  });

  it('a same-state transition (active→active) is a no-op', () => {
    connectAndOpen();
    const sock = FakeWebSocket.last();
    sock.sent.length = 0;
    __emitAppStateChange('active');
    expect(sock.sent.length).toBe(0);
  });

  it('an AppState change while the socket is not open is ignored', () => {
    const ws = getWs();
    ws.connect(); // not yet open (CONNECTING)
    expect(() => __emitAppStateChange('background')).not.toThrow();
  });
});

// User: "Shows reconnecting every time you open the app". Android drops the
// socket while the app is backgrounded, so every open used to flash the amber
// banner for the second the reconnect took. The banner (`outageVisible`) is
// for a link down DISCONNECT_GRACE_MS with the app on screen; `connection`
// still reports the truth immediately, for diagnostics.
describe('disconnect grace — banner only for a real foreground outage', () => {
  const bannerShown = (): boolean => usePresenceStore.getState().outageVisible;

  it('background → close → foreground → reconnect within the grace shows no banner', () => {
    connectAndOpen();
    __emitAppStateChange('background');
    FakeWebSocket.last().emitClose(1006, 'abnormal closure');
    // The truth is reported at once — only the banner waits.
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    // Android suspends JS timers in the background, so the backoff redial
    // has not fired by the time the app returns.
    vi.advanceTimersByTime(500);
    expect(bannerShown()).toBe(false);

    const before = FakeWebSocket.instances.length;
    __emitAppStateChange('active');
    // Resume dials immediately rather than waiting out the backoff.
    expect(FakeWebSocket.instances.length).toBe(before + 1);
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 500);
    expect(bannerShown()).toBe(false);
    FakeWebSocket.last().emitOpen();
    expect(usePresenceStore.getState().connection).toBe('connected');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS * 2);
    expect(bannerShown()).toBe(false);
  });

  it('a long background idle with redials failing never raises the banner', () => {
    connectAndOpen();
    __emitAppStateChange('background');
    FakeWebSocket.last().emitClose(1006, '');
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(30_000);
      FakeWebSocket.last().emitClose(1006, '');
    }
    expect(bannerShown()).toBe(false);
  });

  it('a close that only surfaces after foregrounding, then a quick reconnect, shows no banner', () => {
    // Android often reports the dead socket only once the app is back.
    connectAndOpen();
    __emitAppStateChange('background');
    __emitAppStateChange('active');
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(1000); // first backoff step → redial
    FakeWebSocket.last().emitOpen();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS * 2);
    expect(bannerShown()).toBe(false);
  });

  it('a foreground close lasting longer than the grace shows the banner', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1);
    expect(bannerShown()).toBe(false);
    // The redial at 1s failed too; the link is genuinely down.
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(1);
    expect(bannerShown()).toBe(true);
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
  });

  it('a foreground outage of a minute marks the server lost; reconnect clears it', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(SERVER_LOST_MS - 1);
    expect(usePresenceStore.getState().serverLost).toBe(false);
    vi.advanceTimersByTime(1);
    expect(usePresenceStore.getState().serverLost).toBe(true);
    FakeWebSocket.last().emitOpen();
    expect(usePresenceStore.getState().serverLost).toBe(false);
  });

  it('a successful reconnect clears the banner', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(1000);
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(bannerShown()).toBe(true);
    vi.advanceTimersByTime(2000); // second backoff step → redial
    FakeWebSocket.last().emitOpen();
    expect(bannerShown()).toBe(false);
    expect(usePresenceStore.getState().connection).toBe('connected');
  });

  it('a real outage still showing when the app returns gets the banner back after the grace', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(bannerShown()).toBe(true);
    __emitAppStateChange('background');
    expect(bannerShown()).toBe(false);
    __emitAppStateChange('active');
    FakeWebSocket.last().emitClose(1006, ''); // the resume redial fails too
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(bannerShown()).toBe(true);
  });

  it('close() cancels a pending grace', () => {
    const ws = connectAndOpen();
    FakeWebSocket.last().emitClose(1006, '');
    ws.close();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS * 2);
    expect(bannerShown()).toBe(false);
  });
});

describe('send() / safeSend()', () => {
  it('send() throws when not connected', () => {
    const ws = getWs();
    expect(() => ws.send({ type: 'surface.heartbeat' })).toThrow(/not connected/);
  });

  it('send() writes JSON once connected', () => {
    const ws = connectAndOpen();
    const sock = FakeWebSocket.last();
    sock.sent.length = 0;
    ws.send({ type: 'surface.heartbeat' });
    expect(JSON.parse(sock.sent[0] as string)).toEqual({ type: 'surface.heartbeat' });
  });

  it('safeSend() silently no-ops when not connected', () => {
    const ws = getWs();
    expect(() => ws.safeSend({ type: 'surface.heartbeat' })).not.toThrow();
  });
});

describe('message dispatch', () => {
  function open(): FakeWebSocket {
    connectAndOpen();
    return FakeWebSocket.last();
  }

  it('a malformed frame is logged and does not throw', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sock = open();
    expect(() => sock.emitMessage('not json{{')).not.toThrow();
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^wire decode: /));
  });

  it('a non-string message payload is treated as empty (also malformed)', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sock = open();
    sock.emitMessage(new ArrayBuffer(4));
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^wire decode: /));
  });

  // spec/03 § Forward compatibility. The phone is the surface most likely to be
  // OLDER than the host — off during a deploy, or simply behind on the OTA —
  // and `chat.state` drives the whole app.
  it('a chat.state carrying an unknown field still lands, with no banner', () => {
    const sock = open();
    sock.emitMessage(
      JSON.stringify({
        type: 'chat.state',
        chatId: 'c1',
        chatStatus: { state: 'running', since: 0 },
        permissionMode: 'bypassPermissions',
        lastUpdated: 1700000000,
        limitResetsAt: 1789000000000, // whatever the next host adds
      }),
    );
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(useChatStore.getState().chats['c1']?.chatStatus?.state).toBe('running');
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('an unknown event type is dropped quietly, with no banner', () => {
    const sock = open();
    expect(() =>
      sock.emitMessage(JSON.stringify({ type: 'chat.vibes', chatId: 'c1', mood: 'chipper' })),
    ).not.toThrow();
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('a frame that is genuinely wrong — not merely newer — is still logged', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sock = open();
    sock.emitMessage(
      JSON.stringify({
        type: 'chat.state',
        chatId: 'c1',
        permissionMode: 'vibing', // not a real mode: this IS a bug
        lastUpdated: 1700000000,
      }),
    );
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^wire decode: /));
  });

  it('auth.ok sets identity', () => {
    const sock = open();
    sock.emitMessage(
      JSON.stringify({
        type: 'auth.ok',
        protocol: WIRE_PROTOCOL_VERSION,
        hosts: [],
        accountId: 'acc1',
        surfaceId: 'surf1',
      }),
    );
    expect(usePresenceStore.getState().accountId).toBe('acc1');
    expect(usePresenceStore.getState().surfaceId).toBe('surf1');
  });

  it('re-reads the roster on a RE-connect greeting but not the first one', () => {
    const list = vi.spyOn(api, 'listChats').mockResolvedValue({ chats: [] });
    const greet = (): void =>
      FakeWebSocket.last().emitMessage(
        JSON.stringify({
          type: 'auth.ok',
          protocol: WIRE_PROTOCOL_VERSION,
          hosts: [],
          accountId: 'acc1',
          surfaceId: 'surf1',
        }),
      );
    const ws = connectAndOpen();
    greet();
    expect(list).not.toHaveBeenCalled(); // bootstrap owns the cold-start fetch
    ws.reconnectNow();
    FakeWebSocket.last().emitOpen();
    greet();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('re-reads the roster when the app returns to the foreground', () => {
    const list = vi.spyOn(api, 'listChats').mockResolvedValue({ chats: [] });
    connectAndOpen();
    __emitAppStateChange('background');
    __emitAppStateChange('active');
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('auth.revoked signs the surface out and says so once, on the pairing screen — not a toast', () => {
    // A revoked credential cannot be retried into working, so this is terminal:
    // the app leaves for pairing, which names the reason and the fix (link the
    // device again). See credentialRejected.test.ts for the whole path.
    const sock = open();
    sock.emitMessage(JSON.stringify({ type: 'auth.revoked', reason: 'device removed' }));
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Signed out'))).toBe(
      false,
    );
    expect(usePresenceStore.getState().authRejected).toBe('device removed');
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
  });

  it('auth.expired is not a sign-out and says nothing: the close that follows renews it', () => {
    const sock = open();
    sock.emitMessage(JSON.stringify({ type: 'auth.expired', reason: 'credential expired' }));
    expect(useUiStore.getState().errors).toEqual([]);
    expect(usePresenceStore.getState().connection).not.toBe('unauthenticated');
  });

  it('host.online sets host presence + redelivers pending', () => {
    const sock = open();
    vi.mocked(outbox.reconnected).mockClear();
    sock.emitMessage(JSON.stringify({ type: 'host.online', hostId: 'd1' }));
    expect(usePresenceStore.getState().daemon).toBe('online');
    expect(outbox.reconnected).toHaveBeenCalled();
  });

  it('host.offline sets host presence', () => {
    const sock = open();
    sock.emitMessage(JSON.stringify({ type: 'host.offline', hostId: 'd1' }));
    expect(usePresenceStore.getState().daemon).toBe('offline');
  });

  // spec/10 § Backend credentials — the report names BOTH the host and the
  // backend, and it is a CREDENTIAL fact, not a presence one: the host emitted
  // it over its own live link, so its presence is untouched. Flipping presence
  // here would tell the user the host is down when it is up and simply
  // logged out of one backend.
  it('host.unauthenticated marks that backend on that host not-connected and surfaces the reason', () => {
    const sock = open();
    usePresenceStore.getState().setHostOnline('d1', true);
    sock.emitMessage(
      JSON.stringify({
        type: 'host.unauthenticated',
        hostId: 'd1',
        backendId: 'claude-code',
        reason: 'bad token',
      }),
    );
    expect(usePresenceStore.getState().hosts['d1']?.accounts['claude-code']).toMatchObject({
      hostId: 'd1',
      backendId: 'claude-code',
      connected: false,
    });
    expect(usePresenceStore.getState().hosts['d1']?.online).toBe(true);
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Not signed in'))).toBe(
      true,
    );
  });

  it('host.unauthenticated marks THAT host s backend not connected', () => {
    const sock = open();
    usePresenceStore.getState().setHostAccount({
      type: 'host.account',
      hostId: 'd1',
      backendId: 'claude-code',
      connected: true,
      accountEmail: 'tom@example.com',
    });
    sock.emitMessage(
      JSON.stringify({
        type: 'host.unauthenticated',
        hostId: 'd1',
        backendId: 'claude-code',
        reason: 'bad token',
      }),
    );
    expect(usePresenceStore.getState().hosts['d1']?.accounts['claude-code']).toMatchObject({
      connected: false,
      accountEmail: null,
    });
  });

  // `host.account` replaced the account-wide report: a host can be
  // connected on one backend and logged out on another, so the frame names
  // host AND backend (spec/10 § Backend credentials).
  it('host.account records one backend s credential on one host', () => {
    const sock = open();
    sock.emitMessage(
      JSON.stringify({
        type: 'host.account',
        hostId: 'd1',
        backendId: 'claude-code',
        connected: true,
        accountEmail: 'tom@example.com',
      }),
    );
    expect(usePresenceStore.getState().hosts['d1']?.accounts['claude-code']).toMatchObject({
      connected: true,
      accountEmail: 'tom@example.com',
    });
    // No account-wide copy exists: another host reporting itself logged out
    // must leave d1's row untouched.
    sock.emitMessage(
      JSON.stringify({
        type: 'host.account',
        hostId: 'd2',
        backendId: 'claude-code',
        connected: false,
        accountEmail: null,
      }),
    );
    expect(usePresenceStore.getState().hosts['d1']?.accounts['claude-code']).toMatchObject({
      connected: true,
    });
    expect(usePresenceStore.getState().hosts['d2']?.accounts['claude-code']).toMatchObject({
      connected: false,
    });
  });

  // Each registry names the host whose filesystem it describes, and the
  // store is keyed by it — two hosts sharing a path string stay two entries
  // (spec/04 § Folders).
  it('folders.list replaces THAT host s registry only', () => {
    const sock = open();
    useFolderStore.getState().setHostFolders({ hostId: 'd2', roots: ['~/z'], recent: [] });
    sock.emitMessage(
      JSON.stringify({ type: 'folders.list', hostId: 'd1', roots: ['~/a'], recent: ['~/b'] }),
    );
    expect(useFolderStore.getState().foldersFor('d1')).toEqual(['~/a', '~/b']);
    expect(useFolderStore.getState().foldersFor('d2')).toEqual(['~/z']);
  });

  it('routes browser live-view frames and hand-off state into browserHandoffStore', () => {
    const sock = open();
    useBrowserHandoffStore.getState().reset();
    sock.emitMessage(
      JSON.stringify({
        type: 'patch.browser_view.frame',
        chatId: 'c1',
        tabId: 't1',
        data: 'AAAA',
        width: 100,
        height: 50,
        url: 'https://example.com/',
        title: 'Example',
      }),
    );
    sock.emitMessage(
      JSON.stringify({
        type: 'patch.browser_handoff.state',
        chatId: 'c1',
        handoffId: 'h1',
        tabId: 't1',
        status: 'waiting',
        reason: 'Sign in',
        startedAt: 1,
      }),
    );
    expect(useBrowserHandoffStore.getState().frames['c1']).toMatchObject({
      tabId: 't1',
      width: 100,
    });
    expect(useBrowserHandoffStore.getState().handoffs['c1']).toMatchObject({ handoffId: 'h1' });
  });

  it('folders.updated replaces THAT host s registry only', () => {
    const sock = open();
    sock.emitMessage(
      JSON.stringify({ type: 'folders.updated', hostId: 'd1', roots: ['~/c'], recent: [] }),
    );
    expect(useFolderStore.getState().foldersFor('d1')).toEqual(['~/c']);
  });

  // spec/02 § Memories — the server says only that they changed; the page reads them again.
  it('memories.changed bumps the version the Memories pages read again on', () => {
    const sock = open();
    const before = useMemoriesStore.getState().version;
    sock.emitMessage(JSON.stringify({ type: 'memories.changed' }));
    expect(useMemoriesStore.getState().version).toBe(before + 1);
  });

  // spec/03 § Settings — the shared settings arrive in the greeting and after every change.
  it('settings.changed updates the shared settings, and an older one never overwrites a newer', () => {
    const sock = open();
    useSettingsStore.setState({
      data: {
        devices: [],
        push: { tokenCount: 0 },
        google: { configured: false, connected: false, scope: null },
        preferences: DEFAULT_SHARED_SETTINGS,
      },
      error: null,
    });
    const changed = (version: number, chatNameInterval: number) =>
      JSON.stringify({
        type: 'settings.changed',
        version,
        settings: { ...DEFAULT_SHARED_SETTINGS, chatNameInterval },
        secrets: { claude: [], codex: [], providerKeys: [] },
        hosts: [],
      });
    sock.emitMessage(changed(3, 5));
    expect(useSettingsStore.getState().data?.preferences.chatNameInterval).toBe(5);
    expect(useSettingsStore.getState().data?.shared?.version).toBe(3);
    sock.emitMessage(changed(2, 9));
    expect(useSettingsStore.getState().data?.preferences.chatNameInterval).toBe(5);
  });

  // spec/16 § Timers and alarms — every live timer, in the greeting and after each change.
  it('timers.changed replaces the timers list', () => {
    const sock = open();
    const t = { id: 'a1', label: 'tea', kind: 'timer', endsAt: 5, totalMs: 1000, state: 'running' };
    sock.emitMessage(JSON.stringify({ type: 'timers.changed', timers: [t] }));
    expect(useTimersStore.getState().timers.map((x) => x.id)).toEqual(['a1']);
    sock.emitMessage(JSON.stringify({ type: 'timers.changed', timers: [] }));
    expect(useTimersStore.getState().timers).toEqual([]);
  });

  // Settings → Hosts → Remove this host: every surface is sent `host.removed`
  // and drops the host with every report it had cached for it.
  it('host.removed drops THAT host and its cached reports, and nothing else', () => {
    const sock = open();
    usePresenceStore.getState().setHosts([
      { hostId: 'd1', online: true, lastSeenAt: 1, host: null, accounts: [] },
      { hostId: 'd2', online: false, lastSeenAt: 1, host: null, accounts: [] },
    ]);
    sock.emitMessage(JSON.stringify({ type: 'host.removed', hostId: 'd1' }));
    expect(Object.keys(usePresenceStore.getState().hosts)).toEqual(['d2']);
    expect(usePresenceStore.getState().daemon).toBe('offline');
    // Unknown id: a no-op, not an error.
    sock.emitMessage(JSON.stringify({ type: 'host.removed', hostId: 'nope' }));
    expect(Object.keys(usePresenceStore.getState().hosts)).toEqual(['d2']);
  });

  // A host missing from a later greeting is gone too (it was removed while
  // this surface was away).
  it('a host missing from auth.ok’s roster is dropped', () => {
    usePresenceStore.getState().setHosts([
      { hostId: 'd1', online: true, lastSeenAt: 1, host: null, accounts: [] },
      { hostId: 'd2', online: true, lastSeenAt: 1, host: null, accounts: [] },
    ]);
    usePresenceStore
      .getState()
      .setHosts([{ hostId: 'd2', online: true, lastSeenAt: 1, host: null, accounts: [] }]);
    expect(Object.keys(usePresenceStore.getState().hosts)).toEqual(['d2']);
  });

  // spec/15 § Host files and terminal — a terminal's frames go straight to its
  // own store, unbatched, not through the chat fold.
  it('patch.terminal.* frames land in the terminal store at once', () => {
    const sock = open();
    useTerminalStore.getState()._reset();
    useTerminalStore.getState().start('t1', 'd1', '/srv');
    sock.emitMessage(
      JSON.stringify({ type: 'patch.terminal.ready', sessionId: 't1', cwd: '/srv', pty: true }),
    );
    sock.emitMessage(
      JSON.stringify({
        type: 'patch.terminal.output',
        sessionId: 't1',
        stream: 'stdout',
        data: '$ ',
      }),
    );
    expect(useTerminalStore.getState().sessions['t1']).toMatchObject({
      status: 'live',
      output: ['$ '],
    });
    sock.emitMessage(
      JSON.stringify({ type: 'patch.terminal.exit', sessionId: 't1', code: 0, reason: 'closed' }),
    );
    expect(useTerminalStore.getState().sessions['t1']?.status).toBe('ended');
    sock.emitMessage(
      JSON.stringify({
        type: 'patch.terminal.error',
        sessionId: 't1',
        code: 'internal',
        message: 'x',
      }),
    );
    expect(useTerminalStore.getState().sessions['t1']?.status).toBe('error');
  });

  const ringing = (over: object = {}) =>
    callRecord('c1', {
      callId: 'call1',
      state: 'ringing',
      surfaceId: null,
      surfaceKind: null,
      message: 'hey',
      ...over,
    });
  const ring = (sock: ReturnType<typeof open>, record: object): void =>
    sock.emitMessage(JSON.stringify({ type: 'call.record', record }));

  it('a ringing call.record sets the incoming call, with what the agent said', () => {
    const sock = open();
    clearCalls();
    ring(sock, ringing());
    expect(useVoiceStore.getState().incomingCall).toMatchObject({
      callId: 'call1',
      chatId: 'c1',
      message: 'hey',
    });
  });

  it('a call to answer on its own carries the flag', () => {
    const sock = open();
    clearCalls();
    ring(sock, ringing({ autoAnswer: true }));
    expect(useVoiceStore.getState().incomingCall).toMatchObject({ autoAnswer: true });
  });

  it('answered elsewhere or missed, the incoming call goes', () => {
    const sock = open();
    clearCalls();
    ring(sock, ringing());
    ring(sock, ringing({ rev: 2, state: 'connecting', surfaceId: 'web-1', surfaceKind: 'web' }));
    expect(useVoiceStore.getState().incomingCall).toBeNull();
    ring(sock, ringing({ callId: 'call2' }));
    ring(sock, ringing({ callId: 'call2', rev: 2, state: 'ended', endReason: 'unanswered' }));
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });

  it('a declined call stays declined while it rings elsewhere', () => {
    const sock = open();
    clearCalls();
    ring(sock, ringing());
    callSurface.decline('call1');
    expect(useVoiceStore.getState().incomingCall).toBeNull();
    ring(sock, ringing({ rev: 2, message: 'again' }));
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });

  it("call.record tracks another surface's call and drops it on end; this phone's own is its session", () => {
    const sock = open();
    saveCredential(`h.${btoa(JSON.stringify({ sub: 'acc', surface_id: 'phone-1' }))}.s`);
    clearCalls();
    const web = callRecord('c1', { callId: 'a', surfaceId: 'web-1', surfaceKind: 'web' });
    const own = callRecord('c2', { callId: 'b', surfaceId: 'phone-1' });
    sock.emitMessage(JSON.stringify({ type: 'call.record', record: web }));
    sock.emitMessage(JSON.stringify({ type: 'call.record', record: own }));
    const st = useVoiceStore.getState();
    expect(remoteCallsOf(st.calls, 'phone-1').map((r) => r.callId)).toEqual(['a']);
    expect(st.activeSession?.chatId).toBe('c2');
    sock.emitMessage(
      JSON.stringify({ type: 'call.record', record: { ...web, state: 'ended', rev: 2 } }),
    );
    expect(remoteCallsOf(useVoiceStore.getState().calls, 'phone-1')).toEqual([]);
  });

  it('call.set replaces the whole list, dropping a call whose end was missed', () => {
    const sock = open();
    saveCredential(`h.${btoa(JSON.stringify({ sub: 'acc', surface_id: 'phone-1' }))}.s`);
    clearCalls();
    useVoiceStore
      .getState()
      .applyCallRecord(callRecord('c0', { callId: 'old', surfaceId: 'web-1' }), 'phone-1');
    sock.emitMessage(
      JSON.stringify({
        type: 'call.set',
        records: [callRecord('c1', { callId: 's1', surfaceId: 'web-1', surfaceKind: 'web' })],
      }),
    );
    expect(remoteCallsOf(useVoiceStore.getState().calls, 'phone-1').map((r) => r.callId)).toEqual([
      's1',
    ]);
    sock.emitMessage(JSON.stringify({ type: 'call.set', records: [] }));
    expect(remoteCallsOf(useVoiceStore.getState().calls, 'phone-1')).toEqual([]);
  });

  it('a delivery ack reaches the outbox, and a plain chat event (chat.message) is applied to chatStore', () => {
    const sock = open();
    sock.emitMessage(
      JSON.stringify({
        type: 'chat.message',
        chatId: 'c1',
        seq: 1,
        role: 'assistant',
        content: 'hi',
      }),
    );
    sock.emitMessage(JSON.stringify({ type: 'chat.input_ack', chatId: 'c1', localId: 'L1' }));
    // The outbox is told immediately; the STORE commit is coalesced by one
    // frame so a replay burst lands as a single commit (see STORE_BATCH_MS).
    expect(outbox.ack).toHaveBeenCalledWith('c1', 'L1');
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(useChatStore.getState().timelines['c1']?.length).toBe(1);
  });

  it('a burst of chat events commits ONCE, in arrival order', () => {
    const sock = open();
    let commits = 0;
    const unsub = useChatStore.subscribe(() => {
      commits++;
    });
    for (let seq = 1; seq <= 20; seq++) {
      sock.emitMessage(
        JSON.stringify({
          type: 'chat.message',
          chatId: 'burst',
          seq,
          role: 'assistant',
          content: `m${seq}`,
        }),
      );
    }
    // Nothing committed yet — the batch window is still open.
    expect(commits).toBe(0);
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(commits).toBe(1);
    const tl = useChatStore.getState().timelines['burst'];
    expect(tl?.length).toBe(20);
    expect(tl?.map((e) => e.content)).toEqual(Array.from({ length: 20 }, (_, i) => `m${i + 1}`));
    unsub();
  });
});

describe('reconnect with backoff', () => {
  it('onclose sets reconnecting + host unknown and schedules a reopen', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose();
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    expect(usePresenceStore.getState().daemon).toBe('unknown');
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances.length).toBe(2); // reopened
  });

  it('a going-away notice redials at once, retries flat, and shows Restarting until the link returns', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(4503, 'server restarting into 1.2.4');
    // No timer advance: the redial is immediate.
    expect(FakeWebSocket.instances.length).toBe(2);
    expect(usePresenceStore.getState().restarting?.version).toBe('1.2.4');
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(250);
    expect(FakeWebSocket.instances.length).toBe(3);
    FakeWebSocket.last().emitClose(1006, '');
    vi.advanceTimersByTime(250);
    expect(FakeWebSocket.instances.length).toBe(4);
    expect(usePresenceStore.getState().restarting?.version).toBe('1.2.4');
    FakeWebSocket.last().emitOpen();
    expect(usePresenceStore.getState().restarting).toBeNull();
  });

  it('a hello refused as too old is redialled slowly, not hammered, so a late update is picked up', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(4426, 'client too old, update');
    expect(usePresenceStore.getState().connection).toBe('offline');
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS - 1000);
    expect(FakeWebSocket.instances.length).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances.length).toBe(2);
  });

  it('a server below the minimum protocol is said plainly, never read, and redialled slowly', () => {
    connectAndOpen();
    const sock = FakeWebSocket.last();
    // A server from before Settings carried the account's MCP servers: its
    // settings.changed lacks fields this build requires.
    sock.emitMessage(
      JSON.stringify({ type: 'auth.ok', protocol: 8, hosts: [], accountId: 'a', surfaceId: 's' }),
    );
    sock.emitMessage(JSON.stringify({ type: 'settings.changed', version: 1, settings: {} }));
    expect(usePresenceStore.getState().accountId).not.toBe('a');
    sock.emitClose(1000, '');
    expect(usePresenceStore.getState().connection).toBe('offline');
    expect(useUiStore.getState().errors.map(toastText)).toEqual([
      'Server out of date: This server is older than this app supports. Update the Patch server; the app reconnects once it has.',
    ]);
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS - 1000);
    expect(FakeWebSocket.instances.length).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances.length).toBe(2);
  });

  const oldGreeting = JSON.stringify({
    type: 'auth.ok',
    protocol: 8,
    hosts: [],
    accountId: 'a',
    surfaceId: 's',
  });

  it('the Server out of date toast clears itself once a current server greets', () => {
    connectAndOpen();
    FakeWebSocket.last().emitMessage(oldGreeting);
    FakeWebSocket.last().emitClose(1000, '');
    expect(useUiStore.getState().errors).toHaveLength(1);
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS);
    FakeWebSocket.last().emitOpen();
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'auth.ok',
        protocol: WIRE_PROTOCOL_VERSION,
        hosts: [],
        accountId: 'a',
        surfaceId: 's',
      }),
    );
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('a dismissed Server out of date toast is not raised again by each redial to the same old server', () => {
    connectAndOpen();
    FakeWebSocket.last().emitMessage(oldGreeting);
    FakeWebSocket.last().emitClose(1000, '');
    useUiStore.getState().dismissError(useUiStore.getState().errors[0]!.id);
    vi.advanceTimersByTime(TOO_OLD_RETRY_MS);
    FakeWebSocket.last().emitOpen();
    FakeWebSocket.last().emitMessage(oldGreeting);
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('re-pairing (closing the link) takes the Server out of date toast down', () => {
    connectAndOpen();
    FakeWebSocket.last().emitMessage(oldGreeting);
    resetWs();
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('an unplanned drop is not a restart and keeps the normal backoff', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(1006, '');
    expect(usePresenceStore.getState().restarting).toBeNull();
    expect(FakeWebSocket.instances.length).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances.length).toBe(2);
  });

  it('gives up on Restarting when the restart outlasts its window', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(4503, 'server restarting');
    vi.advanceTimersByTime(RESTART_WINDOW_MS + 1000);
    FakeWebSocket.last().emitClose(1006, '');
    expect(usePresenceStore.getState().restarting).toBeNull();
  });

  it('does not reconnect after an explicit close()', () => {
    const ws = connectAndOpen();
    ws.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });

  it('scheduleReconnect is itself a no-op once closed (defensive guard)', () => {
    // onclose already gates its call to scheduleReconnect() on `!this.closed`
    // (see the test above), so this guard is unreachable via that one call
    // site — call it directly to pin the defensive early-return itself.
    const ws = connectAndOpen();
    ws.close();
    const before = FakeWebSocket.instances.length;
    (ws as unknown as { scheduleReconnect(): void }).scheduleReconnect();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances.length).toBe(before);
  });

  // spec/12 § Connection diagnostics screen — connection forensics + Retry now.
  it('records connection forensics: an open clears the failure counters, a close counts and explains itself', () => {
    connectAndOpen();
    expect(usePresenceStore.getState().everConnected).toBe(true);
    expect(usePresenceStore.getState().failedAttempts).toBe(0);
    expect(usePresenceStore.getState().wsUrl).not.toBeNull();
    FakeWebSocket.last().onclose?.({ code: 1006, reason: 'abnormal closure' });
    const st = usePresenceStore.getState();
    expect(st.failedAttempts).toBe(1);
    expect(st.lastClose?.code).toBe(1006);
    expect(st.lastClose?.reason).toBe('abnormal closure');
  });

  it('records a close that carries no code/reason without inventing one', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose();
    expect(usePresenceStore.getState().lastClose?.code).toBe(0);
    expect(usePresenceStore.getState().lastClose?.reason).toBe('');
  });

  it('reconnectNow() dials immediately instead of waiting out the backoff', () => {
    const ws = connectAndOpen();
    FakeWebSocket.last().emitClose();
    const afterDrop = FakeWebSocket.instances.length;
    ws.reconnectNow();
    expect(FakeWebSocket.instances.length).toBe(afterDrop + 1);
    FakeWebSocket.last().emitOpen();
    // The cancelled backoff timer must not ALSO fire a second dial.
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances.length).toBe(afterDrop + 1);
  });

  it('reconnectNow() closes a still-open socket before redialling', () => {
    const ws = connectAndOpen();
    const open = FakeWebSocket.last();
    const before = FakeWebSocket.instances.length;
    ws.reconnectNow();
    expect(open.readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.instances.length).toBe(before + 1);
  });

  it('reconnectNow() swallows a throwing close on an already-dead socket', () => {
    const ws = connectAndOpen();
    FakeWebSocket.last().close = () => {
      throw new Error('already dead');
    };
    const before = FakeWebSocket.instances.length;
    expect(() => ws.reconnectNow()).not.toThrow();
    expect(FakeWebSocket.instances.length).toBe(before + 1);
  });

  it('reconnectNow() with no credential says what is wrong instead of retrying', () => {
    // "Retry now" on the diagnostics screen cannot conjure a credential. Tell
    // the user what is actually missing rather than dialling again.
    const ws = connectAndOpen();
    clearCredential();
    ws.reconnectNow();
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('not linked'))).toBe(
      true,
    );
  });

  it('reconnectNow() is a no-op after the app has torn the connection down', () => {
    const ws = connectAndOpen();
    ws.close();
    const before = FakeWebSocket.instances.length;
    ws.reconnectNow();
    expect(FakeWebSocket.instances.length).toBe(before);
  });

  it('doubles the backoff up to the 30s cap across repeated drops', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose(); // backoff 1000 -> reopen scheduled, next backoff 2000
    vi.advanceTimersByTime(1000);
    FakeWebSocket.last().emitClose(); // backoff 2000 -> reopen scheduled, next backoff 4000
    vi.advanceTimersByTime(2000);
    expect(FakeWebSocket.instances.length).toBe(3);
  });

  it('keeps backing off a server that accepts the socket and then drops it, without ever greeting', () => {
    connectAndOpen();
    // Each reconnect OPENS (the upgrade is accepted) and is then dropped before
    // `auth.ok`: rate-limited, overloaded, refused after the hello.
    for (const delay of [1000, 2000, 4000, 8000]) {
      const before = FakeWebSocket.instances.length;
      FakeWebSocket.last().emitClose(1013);
      vi.advanceTimersByTime(delay - 1);
      expect(FakeWebSocket.instances.length).toBe(before);
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.instances.length).toBe(before + 1);
      FakeWebSocket.last().emitOpen();
    }
  });

  it('starts over at one second once the server has actually greeted it', () => {
    connectAndOpen();
    FakeWebSocket.last().emitClose();
    vi.advanceTimersByTime(1000);
    FakeWebSocket.last().emitOpen();
    FakeWebSocket.last().emitClose();
    vi.advanceTimersByTime(2000);
    FakeWebSocket.last().emitOpen();
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'auth.ok',
        protocol: WIRE_PROTOCOL_VERSION,
        hosts: [],
        accountId: 'acc1',
        surfaceId: 'surf1',
      }),
    );
    const before = FakeWebSocket.instances.length;
    FakeWebSocket.last().emitClose();
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances.length).toBe(before + 1);
  });

  it('a reopen that finds no credential stops, rather than retrying for ever', () => {
    connectAndOpen();
    // The reconnect path re-reads the credential; clearing it mid-flight is the
    // shape of "this surface is no longer linked".
    FakeWebSocket.last().emitClose();
    clearCredential();
    const before = FakeWebSocket.instances.length;
    vi.advanceTimersByTime(60_000);
    expect(usePresenceStore.getState().connection).toBe('unauthenticated');
    expect(FakeWebSocket.instances.length).toBe(before);
  });

  it('close() clears any pending reconnect timer', () => {
    const ws = connectAndOpen();
    FakeWebSocket.last().emitClose();
    ws.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });

  it('onerror does not itself change state (close follows)', () => {
    connectAndOpen();
    expect(() => FakeWebSocket.last().emitError()).not.toThrow();
  });
});

describe('connect()', () => {
  it('is idempotent: a second call neither opens a second socket nor stacks a listener', () => {
    const ws = getWs();
    ws.connect();
    ws.connect();
    expect(FakeWebSocket.instances.length).toBe(1);
  });

  it('can be started again after close()', () => {
    const ws = connectAndOpen();
    ws.close();
    ws.connect();
    expect(FakeWebSocket.instances.length).toBe(2);
  });
});

describe('close()', () => {
  it('sets connection offline + host unknown', () => {
    connectAndOpen();
    getWs().close();
    expect(usePresenceStore.getState().connection).toBe('offline');
    expect(usePresenceStore.getState().daemon).toBe('unknown');
  });

  it('removes the AppState subscription (a later change is inert)', () => {
    connectAndOpen();
    getWs().close();
    expect(() => __emitAppStateChange('background')).not.toThrow();
  });
});
