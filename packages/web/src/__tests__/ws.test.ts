// Direct coverage of the PatchWs client (src/api/ws.ts): connection lifecycle,
// send()/safeSend(), reconnect backoff, the full dispatch() switch (auth,
// host presence, device sessions, incoming calls + chime, permission-request
// diff routing, permission_response echo), and the module-level active-ws
// registry + defaultWsUrl.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  PatchWs,
  defaultWsUrl,
  setActiveWs,
  getActiveWs,
  STORE_BATCH_MS,
  __resetWireMismatchReloadForTests,
} from '../api/ws.js';
import { RESTART_WINDOW_MS, CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useTerminalStore } from '../stores/terminalStore.js';
import { useHostSearchStore } from '../stores/hostSearchStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { saveCredential, clearCredential } from '../lib/credential.js';
import { noteSignInStarted } from '../lib/signInConfirm.js';

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 0;
  url: string;
  sent: string[] = [];
  listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
  constructor(url: string) {
    this.url = url;
    FakeWS.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.emit('close', { code, reason });
  }
  addEventListener(name: string, cb: (e: MessageEvent) => void): void {
    (this.listeners[name] ??= []).push(cb);
  }
  removeEventListener(): void {}
  emit(name: string, data: unknown): void {
    for (const cb of this.listeners[name] ?? []) cb(data as MessageEvent);
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  receive(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

async function connectAndOpen(url = 'ws://test/ws'): Promise<{ ws: PatchWs; fake: FakeWS }> {
  const ws = new PatchWs(url);
  ws.connect();
  await Promise.resolve();
  const fake = FakeWS.instances[FakeWS.instances.length - 1]!;
  fake.open();
  return { ws, fake };
}

beforeEach(() => {
  FakeWS.instances = [];
  (globalThis as unknown as { WebSocket: typeof FakeWS }).WebSocket = FakeWS;
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'offline',
    hostOnline: false,
    wsUrl: null,
    everConnected: false,
    failedAttempts: 0,
    lastClose: null,
    accountId: null,
    surfaceId: null,
    hosts: {},
  });
  useVoiceStore.setState({ note: null, call: null, incomingCall: null, permission: null });
  useUiStore.getState().clearToasts();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setActiveWs(null);
});

describe('PatchWs connection lifecycle', () => {
  it('connect() transitions presence to connecting then connected on open', async () => {
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    expect(usePresenceStore.getState().connection).toBe('connecting');
    await Promise.resolve();
    FakeWS.instances[0]!.open();
    expect(usePresenceStore.getState().connection).toBe('connected');
    ws.close();
  });

  it('sends a hello frame with the bearer when a credential is stored, without one otherwise', async () => {
    const { fake } = await connectAndOpen();
    const hello = fake.sent.map((s) => JSON.parse(s)).find((e) => e.type === 'hello');
    expect(hello).toBeDefined();
    expect(hello.clientType).toBe('surface-web');
    // Every connect states who this surface is (spec/10 § Surface linking).
    expect(hello.deviceId).toEqual(expect.any(String));
    expect(hello.deviceName).toEqual(expect.any(String));
    expect('auth' in hello).toBe(false); // no credential stored in this test
  });

  it('includes the stored credential as `auth` on the hello frame', async () => {
    const b64url = (o: unknown) =>
      btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const jwt = `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-1' })}.sig`;
    saveCredential(jwt);
    const { fake } = await connectAndOpen();
    const hello = fake.sent.map((s) => JSON.parse(s)).find((e) => e.type === 'hello');
    expect(hello.auth).toBe(jwt);
    clearCredential();
  });

  it('close() sets presence offline, clears the socket, and resets the delivery tracker', async () => {
    const { ws } = await connectAndOpen();
    ws.close();
    expect(usePresenceStore.getState().connection).toBe('offline');
  });

  it('a socket-level close (not app teardown) transitions to reconnecting and schedules a retry', async () => {
    vi.useFakeTimers();
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.open();
    expect(usePresenceStore.getState().connection).toBe('connected');
    // Server drops the connection (not a user-initiated ws.close()).
    fake.close();
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    vi.advanceTimersByTime(1500);
    // A new FakeWS instance was created by the reconnect.
    expect(FakeWS.instances.length).toBeGreaterThan(1);
    ws.close();
  });

  it('reconnect backoff doubles on repeated drops (each drop before a successful open)', async () => {
    vi.useFakeTimers();
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    await Promise.resolve();
    let fake = FakeWS.instances[0]!;
    // First drop (never opened) → scheduled at the initial 1000ms backoff,
    // which then doubles to 2000ms for the NEXT drop.
    fake.close();
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances.length).toBe(2);
    fake = FakeWS.instances[1]!;
    // Second drop (still never opened, so backoff was never reset) — must wait
    // the doubled 2000ms, not another 1000ms.
    fake.close();
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances.length).toBe(2); // not yet
    vi.advanceTimersByTime(1000); // now at 2000ms since the second drop
    expect(FakeWS.instances.length).toBe(3);
    ws.close();
  });

  it('a going-away notice redials at once and shows Restarting with the target version', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.close(4503, 'server restarting into 1.2.4');
    // No timer advance: the redial is immediate, not a backoff step.
    expect(FakeWS.instances.length).toBe(2);
    expect(usePresenceStore.getState().restarting?.version).toBe('1.2.4');
    // The server is still down: retries are a flat 250ms, not 1s, 2s, 4s...
    FakeWS.instances[1]!.close(1006, '');
    vi.advanceTimersByTime(250);
    expect(FakeWS.instances.length).toBe(3);
    FakeWS.instances[2]!.close(1006, '');
    vi.advanceTimersByTime(250);
    expect(FakeWS.instances.length).toBe(4);
    expect(usePresenceStore.getState().restarting?.version).toBe('1.2.4');
    // Back: the state clears the moment the connection returns.
    FakeWS.instances[3]!.open();
    expect(usePresenceStore.getState().restarting).toBeNull();
    ws.close();
  });

  it('falls back to Offline behaviour when the restart outlasts its window', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.close(4503, 'server restarting');
    expect(usePresenceStore.getState().restarting?.version).toBeNull();
    vi.advanceTimersByTime(RESTART_WINDOW_MS + 1000);
    FakeWS.instances[FakeWS.instances.length - 1]!.close(1006, '');
    expect(usePresenceStore.getState().restarting).toBeNull();
    ws.close();
  });

  it('an unplanned drop is not a restart and keeps the normal backoff', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.close(1006, '');
    expect(usePresenceStore.getState().restarting).toBeNull();
    expect(FakeWS.instances.length).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances.length).toBe(2);
    ws.close();
  });

  it('does not reconnect after an intentional close()', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    ws.close();
    const countAfterClose = FakeWS.instances.length;
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBe(countAfterClose);
    void fake;
  });

  it('close() cancels a pending reconnect timer so it never fires', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.close(); // socket drop schedules a reconnect
    expect(usePresenceStore.getState().connection).toBe('reconnecting');
    ws.close(); // app teardown before the reconnect timer fires
    const countAfterClose = FakeWS.instances.length;
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBe(countAfterClose); // the cancelled timer never fired
  });

  // spec/12 § Connection diagnostics screen — connection forensics + Retry now.
  it('records connection forensics: an open clears the failure counters, a close counts and explains itself', async () => {
    const { ws, fake } = await connectAndOpen('ws://test/ws');
    expect(usePresenceStore.getState().everConnected).toBe(true);
    expect(usePresenceStore.getState().wsUrl).toBe('ws://test/ws');
    expect(usePresenceStore.getState().failedAttempts).toBe(0);
    fake.emit('close', { code: 1006, reason: 'abnormal closure' });
    const st = usePresenceStore.getState();
    expect(st.failedAttempts).toBe(1);
    expect(st.lastClose?.code).toBe(1006);
    expect(st.lastClose?.reason).toBe('abnormal closure');
    ws.close();
  });

  it('records a close that carries no code/reason without inventing one', async () => {
    const { ws, fake } = await connectAndOpen();
    fake.close(); // FakeWS emits a bare close event, like a browser abort
    expect(usePresenceStore.getState().lastClose).toEqual({
      code: 0,
      reason: '',
      at: expect.any(Number) as unknown as number,
    });
    ws.close();
  });

  it('reconnectNow() dials immediately instead of waiting out the backoff', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.close();
    const countAfterDrop = FakeWS.instances.length;
    ws.reconnectNow();
    expect(FakeWS.instances.length).toBe(countAfterDrop + 1);
    // The cancelled backoff timer must not ALSO fire a second dial.
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBe(countAfterDrop + 1);
    ws.close();
  });

  it('reconnectNow() closes a still-open socket before redialling', async () => {
    const { ws, fake } = await connectAndOpen();
    const countBefore = FakeWS.instances.length;
    ws.reconnectNow();
    expect(fake.readyState).toBe(3);
    expect(FakeWS.instances.length).toBe(countBefore + 1);
    ws.close();
  });

  it("reconnectNow() on an open socket does not also dial from the old socket's close", async () => {
    vi.useFakeTimers();
    const { ws } = await connectAndOpen();
    const countBefore = FakeWS.instances.length;
    ws.reconnectNow();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBe(countBefore + 1);
    ws.close();
  });

  it('a late close from the replaced socket leaves the live one alone', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.close = (): void => {
      fake.readyState = 3; // the real event arrives later, after the redial
    };
    ws.reconnectNow();
    const live = FakeWS.instances[FakeWS.instances.length - 1]!;
    live.open();
    const countBefore = FakeWS.instances.length;
    fake.emit('close', {});
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBe(countBefore);
    expect(usePresenceStore.getState().connection).toBe('connected');
    ws.close();
  });

  it('reconnectNow() swallows a throwing close on an already-dead socket', async () => {
    const { ws, fake } = await connectAndOpen();
    fake.close = () => {
      throw new Error('already dead');
    };
    const countBefore = FakeWS.instances.length;
    expect(() => ws.reconnectNow()).not.toThrow();
    expect(FakeWS.instances.length).toBe(countBefore + 1);
    ws.close();
  });

  it('reconnectNow() is a no-op after the app has torn the connection down', async () => {
    const { ws } = await connectAndOpen();
    ws.close();
    const countAfterClose = FakeWS.instances.length;
    ws.reconnectNow();
    expect(FakeWS.instances.length).toBe(countAfterClose);
  });

  it('scheduleReconnect is a defensive no-op if invoked after the socket is already closed', async () => {
    vi.useFakeTimers();
    const { ws } = await connectAndOpen();
    ws.close();
    const countAfterClose = FakeWS.instances.length;
    // Directly exercise the private method's own `if (this.closed) return`
    // guard — the sole call site (the 'close' listener) already checks
    // `this.closed` first, so this defensive duplicate is otherwise dead.
    (ws as unknown as { scheduleReconnect(): void }).scheduleReconnect();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBe(countAfterClose);
  });
});

const authOk = { type: 'auth.ok', accountId: 'a', surfaceId: 's', hosts: [], accountFeed: true };

const historyRow = (chatId: string, hostId = 'd1') => ({
  chatId,
  hostId,
  permissionMode: 'bypassPermissions' as const,
  name: null,
  folder: '~/x',
  chatStatus: { state: 'idle' as const, since: 0 },
  status: 'active' as const,
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated: 1,
});

function sentOf(fake: FakeWS, type: string): Array<Record<string, unknown>> {
  return fake.sent
    .map((s) => JSON.parse(s) as Record<string, unknown>)
    .filter((e) => e['type'] === type);
}

function historyAsks(fake: FakeWS, chatId: string): Array<Record<string, unknown>> {
  return sentOf(fake, 'chat.history_request').filter((e) => e['chatId'] === chatId);
}

function feedFollows(fake: FakeWS): Array<{ chatId: string; after: number }> {
  const resume = sentOf(fake, 'feed.resume').at(-1) as
    | { follow: Array<{ chatId: string; after: number }> }
    | undefined;
  return resume?.follow ?? [];
}

describe('PatchWs history cursor excludes non-durable entries', () => {
  it('skips an optimistic (localId-carrying) entry and a still-streaming entry', async () => {
    useChatStore.getState().hydrate([historyRow('c-mixed')]);
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-mixed',
      seq: 2,
      role: 'assistant',
      content: 'durable',
    } as never);
    useChatStore.getState().addLocalMessage('c-mixed', 'not yet acked', 'lid-1');
    useChatStore.getState().applyEvent({
      type: 'chat.message_delta',
      chatId: 'c-mixed',
      messageSeq: 99,
      delta: 'partial…',
    } as never);
    const { ws, fake } = await connectAndOpen();
    fake.receive(authOk);
    // NOT 99 — the streaming/optimistic entries are excluded.
    expect(feedFollows(fake)).toEqual([{ chatId: 'c-mixed', after: 2 }]);
    ws.requestHistory('c-mixed', { force: true });
    expect(historyAsks(fake, 'c-mixed')[0]?.['after']).toBe(2);
    ws.close();
  });
});

describe('PatchWs history cursor ignores a lone error row', () => {
  it('asks for the last screen when the only entry held is a failed-turn error', async () => {
    useChatStore.getState().hydrate([historyRow('c-err')]);
    // A failed turn's error is fanned out to every surface, so it lands in a
    // chat this surface never opened and becomes its only timeline entry.
    useChatStore.getState().applyEvent({
      type: 'chat.error',
      chatId: 'c-err',
      seq: 500,
      error: { code: 'sdk_error', message: 'process ended mid-turn' },
    } as never);
    const { ws, fake } = await connectAndOpen();
    fake.receive(authOk);
    ws.requestHistory('c-err', { force: true });
    // No `after`: the history before the error is still unseen.
    expect(historyAsks(fake, 'c-err')[0]).not.toHaveProperty('after');
    ws.close();
  });
});

describe('PatchWs requestHistory dedup guard vs. a deliberately cleared timeline', () => {
  // Switching tracks (ChatRoute's handleSwitchTrack) clears the timeline back
  // to empty and re-requests immediately — which recomputes the same empty
  // cursor the first load cached, so the plain dedup guard drops the request
  // that was supposed to fetch the new track's history.
  it('a plain re-request after clearing the timeline is swallowed by the empty cursor', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    const { ws, fake } = await connectAndOpen();
    ws.requestHistory('c-1');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-1',
      seq: 7,
      role: 'assistant',
      content: 'loaded',
    } as never);
    useChatStore.getState().clearTimeline('c-1');
    ws.requestHistory('c-1');
    expect(historyAsks(fake, 'c-1')).toHaveLength(1);
    ws.close();
  });

  it('`force` bypasses the cursor so the cleared timeline actually refills', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    const { ws, fake } = await connectAndOpen();
    ws.requestHistory('c-1');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-1',
      seq: 7,
      role: 'assistant',
      content: 'loaded',
    } as never);
    useChatStore.getState().clearTimeline('c-1');
    ws.requestHistory('c-1', { force: true });
    const asks = historyAsks(fake, 'c-1');
    expect(asks).toHaveLength(2);
    expect(asks[1]).not.toHaveProperty('after');
    ws.close();
  });
});

describe('PatchWs requestHistory same-cursor guard only covers an ask in flight', () => {
  it('asks again from the same cursor once the first ask was answered empty', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    const { ws, fake } = await connectAndOpen();
    ws.requestHistory('c-1');
    const requestId = historyAsks(fake, 'c-1')[0]!['requestId'];
    fake.receive({
      type: 'chat.history',
      requestId,
      chatId: 'c-1',
      entries: [],
      more: false,
      through: -1,
      pending: [],
      queued: [],
    });
    ws.requestHistory('c-1');
    expect(historyAsks(fake, 'c-1')).toHaveLength(2);
    ws.close();
  });

  it('asks again from the same cursor once an unanswered ask is presumed lost', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    const { ws, fake } = await connectAndOpen();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      ws.requestHistory('c-1');
      ws.requestHistory('c-1');
      expect(historyAsks(fake, 'c-1')).toHaveLength(1);
      vi.advanceTimersByTime(11_000);
      ws.requestHistory('c-1');
      expect(historyAsks(fake, 'c-1')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      ws.close();
    }
  });
});

describe("PatchWs history cursor vs. the hub dropping this surface's subscriptions", () => {
  // `chat.focus_change` with `chatId: null` is "unsubscribe from everything":
  // re-opening the chat must ask again even from the same cursor, or nothing
  // resubscribes it and the reply that arrived while away never renders.
  it('re-opening a chat after focus was cleared asks for its history again', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    const { ws, fake } = await connectAndOpen();
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-1',
      seq: 0,
      role: 'user',
      content: 'why',
    } as never);
    ws.requestHistory('c-1');
    ws.send({ type: 'chat.focus_change', chatId: null } as never);
    ws.requestHistory('c-1');
    expect(historyAsks(fake, 'c-1')).toHaveLength(2);
    ws.close();
  });

  it('focusing a chat does not drop the cursor of another', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    const { ws, fake } = await connectAndOpen();
    ws.requestHistory('c-1');
    ws.send({ type: 'chat.focus_change', chatId: 'c-2' } as never);
    ws.requestHistory('c-1');
    expect(historyAsks(fake, 'c-1')).toHaveLength(1);
    ws.close();
  });
});

describe('PatchWs history pages (spec/03 § Chat history)', () => {
  const page = (entries: unknown[], pending: unknown[] = []) => ({
    type: 'chat.history',
    requestId: 'r',
    chatId: 'c1',
    entries,
    more: false,
    through: 9,
    pending,
    queued: [],
  });

  beforeEach(() => {
    useChatStore
      .getState()
      .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/proj' });
    useUiStore.setState({ pendingDiffByChat: {} });
  });

  it('applies a whole page in one commit, in order, with no coalescing wait', async () => {
    const { ws, fake } = await connectAndOpen();
    fake.receive(
      page([
        { type: 'chat.message', chatId: 'c1', seq: 0, role: 'user', content: 'first' },
        { type: 'chat.message', chatId: 'c1', seq: 1, role: 'assistant', content: 'second' },
        { type: 'chat.message', chatId: 'c1', seq: 2, role: 'user', content: 'third' },
      ]),
    );
    const timeline = useChatStore.getState().timelines['c1'] ?? [];
    expect(timeline.map((e) => e.content)).toEqual(['first', 'second', 'third']);
    ws.close();
  });

  it('a still-pending Edit request in a page reopens the diff', async () => {
    const { ws, fake } = await connectAndOpen();
    fake.receive(
      page(
        [],
        [
          {
            type: 'chat.permission_request',
            chatId: 'c1',
            requestId: 'r1',
            seq: 1,
            request: {
              tool: 'Edit',
              args: { file_path: '/proj/a.ts', old_string: 'old', new_string: 'new' },
            },
          },
        ],
      ),
    );
    expect(useUiStore.getState().pendingDiffByChat['c1']).toMatchObject({
      requestId: 'r1',
      filePath: '/proj/a.ts',
    });
    ws.close();
  });

  it('a pending permission request in a page raises the mid-voice banner', async () => {
    useVoiceStore.getState().startNote('c1', 'ptt');
    const { ws, fake } = await connectAndOpen();
    fake.receive(
      page(
        [],
        [
          {
            type: 'chat.permission_request',
            chatId: 'c1',
            requestId: 'r1',
            seq: 1,
            request: { tool: 'Bash', args: { command: 'ls' } },
          },
        ],
      ),
    );
    expect(useVoiceStore.getState().permission?.requestId).toBe('r1');
    ws.close();
  });

  it('an answered question in a page resolves its card and clears the banner', async () => {
    useVoiceStore
      .getState()
      .setPermission({ requestId: 'r1', chatId: 'c1', summary: 'Approve Bash?' });
    const { ws, fake } = await connectAndOpen();
    fake.receive(
      page([
        {
          type: 'chat.permission_request',
          chatId: 'c1',
          requestId: 'r1',
          seq: 1,
          request: { tool: 'Bash', args: { command: 'ls' } },
        },
        { type: 'chat.permission_response', chatId: 'c1', requestId: 'r1', approve: true },
      ]),
    );
    expect(useVoiceStore.getState().permission).toBeNull();
    const card = useChatStore
      .getState()
      .timelines['c1']!.find((e) => e.kind === 'permission' && e.requestId === 'r1');
    expect(card?.permissionResolved).toBe('approve');
    ws.close();
  });
});

describe('PatchWs cold start loads metadata only (no per-chat transcript fan-in)', () => {
  it('asks for no chat history on connect; the feed follows only the chats held', async () => {
    useChatStore.getState().hydrate([historyRow('c-1'), historyRow('c-2'), historyRow('c-3')]);
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-1',
      seq: 4,
      role: 'assistant',
      content: 'already rendered',
    } as never);
    const { ws, fake } = await connectAndOpen();
    fake.receive(authOk);
    expect(sentOf(fake, 'chat.history_request')).toEqual([]);
    expect(feedFollows(fake)).toEqual([{ chatId: 'c-1', after: 4 }]);
    ws.close();
  });

  it('follows the chat on screen, even one the roster does not list yet', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    useChatStore.getState().setActiveChat('c-deep-link');
    const { ws, fake } = await connectAndOpen();
    fake.receive(authOk);
    expect(feedFollows(fake)).toEqual([{ chatId: 'c-deep-link', after: -1 }]);
    ws.close();
  });
});

describe('PatchWs when a host comes back', () => {
  // A returning host's events reach this surface live from the server's record,
  // so nothing is asked of it chat by chat.
  it('asks for no history', async () => {
    useChatStore.getState().hydrate([historyRow('c-1')]);
    useChatStore.getState().setActiveChat('c-1');
    const { ws, fake } = await connectAndOpen();
    fake.receive(authOk);
    const before = sentOf(fake, 'chat.history_request').length;
    fake.receive({ type: 'host.online', hostId: 'd1' });
    expect(sentOf(fake, 'chat.history_request').length).toBe(before);
    ws.close();
  });
});

describe('PatchWs send / safeSend', () => {
  it('send() throws when not connected (no active socket)', () => {
    const ws = new PatchWs('ws://test/ws');
    expect(() => ws.send({ type: 'surface.heartbeat' })).toThrow('PatchWs: not connected');
  });

  it('send() throws when the socket exists but is not OPEN yet', async () => {
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    await Promise.resolve();
    // FakeWS starts at readyState 0 (not yet opened).
    expect(() => ws.send({ type: 'surface.heartbeat' })).toThrow('PatchWs: not connected');
    ws.close();
  });

  it('send() delivers the JSON-encoded event once OPEN', async () => {
    const { ws, fake } = await connectAndOpen();
    fake.sent.length = 0;
    ws.send({ type: 'surface.heartbeat' });
    expect(fake.sent).toEqual([JSON.stringify({ type: 'surface.heartbeat' })]);
    ws.close();
  });

  it('foreground()/background() are silent no-ops (safeSend) when not connected', () => {
    const ws = new PatchWs('ws://test/ws');
    expect(() => ws.foreground()).not.toThrow();
    expect(() => ws.background()).not.toThrow();
  });

  it('the visibilitychange handler is a no-op while the socket is not yet OPEN', async () => {
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.sent.length = 0;
    // FakeWS starts at readyState 0 (CONNECTING) — the guard should return early.
    expect(() => document.dispatchEvent(new Event('visibilitychange'))).not.toThrow();
    expect(fake.sent).toEqual([]);
    ws.close();
  });

  it('safeSend is a no-op when the socket exists but is not yet OPEN', async () => {
    const ws = new PatchWs('ws://test/ws');
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.sent.length = 0;
    // FakeWS starts at readyState 0 (CONNECTING) — foreground()'s safeSend must no-op.
    ws.foreground();
    expect(fake.sent).toEqual([]);
    ws.close();
  });

  it('starting the heartbeat twice in a row does not create a second interval', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.sent.length = 0;
    ws.foreground(); // starts the heartbeat
    ws.foreground(); // second call — startHeartbeat's guard must no-op
    vi.advanceTimersByTime(30_000);
    // If a second interval had been created, we'd see roughly double the beats.
    const beats = fake.sent.filter((s) => s.includes('surface.heartbeat')).length;
    expect(beats).toBeGreaterThanOrEqual(2);
    expect(beats).toBeLessThan(6); // well under what a duplicate interval would produce
    ws.close();
  });
});

describe('PatchWs message dispatch — malformed frames', () => {
  let originalLocation: Location;
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetWireMismatchReloadForTests();
    originalLocation = window.location;
    reload = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...originalLocation, reload },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      configurable: true,
      writable: true,
    });
  });

  // A frame decodeCompat cannot tolerate (not "newer sender, unknown field/
  // type" — a genuine shape mismatch) is stronger evidence of stale-bundle
  // skew than onServerVersion's auth.ok hash check can catch on its own,
  // since it fires on a live connection with no reconnect in between. Rather
  // than drop the one frame and leave the chat silently missing content (NO
  // FALLBACK, CLAUDE.md), the surface reloads to pick up a current bundle.
  it('a non-JSON/schema-invalid message reloads instead of throwing', async () => {
    const { fake } = await connectAndOpen();
    expect(() => fake.emit('message', { data: 'not json at all' })).not.toThrow();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('with Update automatically off, a bad frame stages the banner and does not reload', async () => {
    const prefs = usePreferencesStore.getState().preferences;
    usePreferencesStore.setState({ preferences: { ...prefs, autoUpdateHosts: false } });
    try {
      const { fake } = await connectAndOpen();
      fake.emit('message', { data: 'not json at all' });
      expect(reload).not.toHaveBeenCalled();
      expect(useWebUpdateStore.getState().staleSince).not.toBeNull();
    } finally {
      usePreferencesStore.setState({ preferences: prefs });
      useWebUpdateStore.getState().clear();
    }
  });

  it('with Update automatically off, repeated bad frames log once and stage the banner once', async () => {
    const prefs = usePreferencesStore.getState().preferences;
    usePreferencesStore.setState({ preferences: { ...prefs, autoUpdateHosts: false } });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const setAvailable = vi.spyOn(useWebUpdateStore.getState(), 'setAvailable');
    try {
      const { fake } = await connectAndOpen();
      fake.emit('message', { data: 'not json at all' });
      fake.emit('message', { data: 'still not json' });
      fake.emit('message', { data: new ArrayBuffer(4) });
      const wireErrors = errSpy.mock.calls.filter((c) => String(c[0]).includes('[patch] wire:'));
      expect(wireErrors).toHaveLength(1);
      expect(setAvailable).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      setAvailable.mockRestore();
      usePreferencesStore.setState({ preferences: prefs });
      useWebUpdateStore.getState().clear();
    }
  });

  it('a non-string message payload is treated as an empty/invalid frame and reloads (no throw)', async () => {
    const { fake } = await connectAndOpen();
    expect(() => fake.emit('message', { data: new ArrayBuffer(4) })).not.toThrow();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a burst of bad frames before navigation completes reloads only once', async () => {
    const { fake } = await connectAndOpen();
    fake.emit('message', { data: 'not json at all' });
    fake.emit('message', { data: 'still not json' });
    fake.emit('message', { data: new ArrayBuffer(4) });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // The frame itself can be perfectly valid and still break the store: a
  // reducer edge case throws partway through `applyEvents`' single fold, and
  // without this the whole deferred batch — which can hold events already
  // committed as FAR as a user message and a tool call, plus the still-queued
  // assistant reply and the `chat.state` that clears the spinner — is lost
  // with no error on screen, leaving the chat spinning forever. Same remedy
  // as a malformed frame: fail loud and reload rather than silently drop it.
  it('a throw from applyEvents reloads instead of silently losing the whole batch', async () => {
    vi.useFakeTimers();
    const { fake } = await connectAndOpen();
    const applyEvents = vi.spyOn(useChatStore.getState(), 'applyEvents').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() =>
      fake.receive({ type: 'chat.spawned', chatId: 'c1', hostId: 'd1', folder: '~/p' }),
    ).not.toThrow();
    expect(() => vi.advanceTimersByTime(STORE_BATCH_MS)).not.toThrow();
    expect(reload).toHaveBeenCalledTimes(1);
    applyEvents.mockRestore();
  });
});

describe('PatchWs message dispatch — frames from a NEWER host (spec/03 § Forward compatibility)', () => {
  it('renders a chat.state carrying a field this build has never heard of', async () => {
    vi.useFakeTimers();
    const { fake } = await connectAndOpen();

    fake.receive({
      type: 'chat.state',
      chatId: 'c1',
      chatStatus: { state: 'running', since: 0 },
      permissionMode: 'bypassPermissions',
      lastUpdated: 1700000000,
      // Whatever the next host adds. This is the frame that drives the
      // sidebar and the chat view, so dropping it does not degrade the surface,
      // it stops it.
      limitResetsAt: 1789000000000,
    });

    // The state landed …
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(useChatStore.getState().chats['c1']?.chatStatus?.state).toBe('running');
    // … and the user was told nothing, because nothing is wrong.
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('drops an event type this build has never heard of without a banner', async () => {
    const { fake } = await connectAndOpen();

    expect(() => fake.receive({ type: 'chat.vibes', chatId: 'c1', mood: 'chipper' })).not.toThrow();

    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('still reloads on a frame that is genuinely malformed, not merely newer', async () => {
    __resetWireMismatchReloadForTests();
    const originalLocation = window.location;
    const reload = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...originalLocation, reload },
      configurable: true,
      writable: true,
    });
    try {
      const { fake } = await connectAndOpen();

      fake.receive({
        type: 'chat.state',
        chatId: 'c1',
        permissionMode: 'vibing', // not a real mode — this IS a bug
        lastUpdated: 1700000000,
      });

      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'location', {
        value: originalLocation,
        configurable: true,
        writable: true,
      });
    }
  });
});

describe('PatchWs dispatch — replay bursts commit as one batch', () => {
  // A `chat.replay` re-emits a whole transcript as one WireEvent frame per
  // entry — measured at 582 events in 444ms on a busy chat. Committing each to
  // the store separately meant a re-render per message, so opening a chat
  // visibly filled in one message at a time and scroll-chased the growing
  // content the whole way down. Events are gathered for one frame and applied
  // as a single commit instead.
  it('a burst of chat events commits ONCE, in arrival order', async () => {
    vi.useFakeTimers();
    const { fake } = await connectAndOpen();
    let commits = 0;
    const unsub = useChatStore.subscribe(() => {
      commits++;
    });
    for (let seq = 1; seq <= 20; seq++) {
      fake.receive({
        type: 'chat.message',
        chatId: 'burst',
        seq,
        role: 'assistant',
        content: `m${seq}`,
      });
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

  it('close() flushes what is already queued rather than dropping it', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();
    fake.receive({ type: 'chat.message', chatId: 'c9', seq: 0, role: 'user', content: 'hi' });
    // Still inside the batch window — not committed yet.
    expect(useChatStore.getState().timelines['c9']).toBeUndefined();
    ws.close();
    expect(useChatStore.getState().timelines['c9']?.length).toBe(1);
  });
});

describe('PatchWs dispatch — auth events', () => {
  it('auth.ok sets identity and starts the heartbeat when the document is visible', async () => {
    vi.useFakeTimers();
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'auth.ok', hosts: [], accountId: 'acc-1', surfaceId: 'web-1' });
    expect(usePresenceStore.getState().accountId).toBe('acc-1');
    expect(usePresenceStore.getState().surfaceId).toBe('web-1');
  });

  it('auth.ok does NOT start the heartbeat while the document is hidden', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    vi.useFakeTimers();
    const { fake } = await connectAndOpen();
    fake.sent.length = 0;
    fake.receive({ type: 'auth.ok', hosts: [], accountId: 'acc-1', surfaceId: 'web-1' });
    vi.advanceTimersByTime(30_000);
    expect(fake.sent.some((s) => s.includes('surface.heartbeat'))).toBe(false);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  });

  it('auth.ok while the document is hidden tells the server the window is hidden', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    try {
      const { fake } = await connectAndOpen();
      fake.sent.length = 0;
      fake.receive({ type: 'auth.ok', hosts: [], accountId: 'acc-1', surfaceId: 'web-1' });
      expect(fake.sent.some((s) => s.includes('surface.backgrounded'))).toBe(true);
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    }
  });

  it('auth.revoked signs the surface out — a dead credential is not a toast', async () => {
    // Terminal, not a notice to dismiss: the credential can never work again,
    // so the shell drops it and shows sign-in with the reason (main.tsx listens
    // for this). See CredentialRejected.test.tsx for the whole path.
    const heard: string[] = [];
    window.addEventListener('patch:credential-rejected', (e) =>
      heard.push((e as CustomEvent<string>).detail),
    );
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'auth.revoked', reason: 'manual revoke' });
    expect(heard).toEqual(['manual revoke']);
  });

  it('auth.expired pushes a non-destructive notice toast', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'auth.expired', reason: 'ttl' });
    expect(useUiStore.getState().errors[0]).toMatchObject({
      message: 'Session expired',
      detail: 'ttl',
    });
  });
});

describe('PatchWs dispatch — host refusals addressed to no chat (pending-spawn)', () => {
  // `host.update` (and a settings/memory edit) refused by the host has no
  // chat of its own to land the reason on, so it arrives as a `chat.error`
  // addressed to the `pending-spawn` sentinel — nothing in the sidebar shows
  // that id, so without surfacing it here the Settings → Hosts "Update"
  // button looked like it had done nothing at all (2026-09-28).
  it('surfaces the host’s reason as a toast', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.error',
      chatId: 'pending-spawn',
      error: { code: 'invalid_frame', message: 'host.update: host d1 did not update — reason' },
      seq: -1,
    });
    expect(
      useUiStore.getState().errors.some((e) => (e.detail ?? '').includes('did not update')),
    ).toBe(true);
  });
});

describe('PatchWs dispatch — host presence', () => {
  it('host.online sets hostOnline true', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'host.online', hostId: 'd1' });
    expect(usePresenceStore.getState().hostOnline).toBe(true);
  });

  it('host.offline sets hostOnline false', async () => {
    const { fake } = await connectAndOpen();
    usePresenceStore.getState().setHostOnline('d1', true);
    fake.receive({ type: 'host.offline', hostId: 'd1' });
    expect(usePresenceStore.getState().hostOnline).toBe(false);
  });

  it('confirms a sign-in started here with a toast, without bringing the app forward', async () => {
    const requestRaise = vi.fn();
    const notify = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { requestRaise, notify };
    const { fake } = await connectAndOpen();
    const account = (connected: boolean): Record<string, unknown> => ({
      type: 'host.account',
      hostId: 'd1',
      backendId: 'claude-code',
      connected,
    });
    fake.receive(account(false));
    noteSignInStarted();
    expect(notify).not.toHaveBeenCalled();
    fake.receive(account(true));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      title: 'Signed in',
      body: 'Claude is connected.',
      kind: 'sign-in',
    });
    fake.receive(account(true));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(requestRaise).not.toHaveBeenCalled();
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('stays in the background when a restarting host reconnects its accounts', async () => {
    const requestRaise = vi.fn();
    const notify = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { requestRaise, notify };
    const { fake } = await connectAndOpen();
    const account = (connected: boolean): Record<string, unknown> => ({
      type: 'host.account',
      hostId: 'd1',
      backendId: 'claude-code',
      connected,
    });
    fake.receive(account(true));
    fake.receive(account(false));
    fake.receive(account(true));
    expect(requestRaise).not.toHaveBeenCalled();
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('host.account updates that host+backend, and the account summary', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'host.account',
      hostId: 'd1',
      backendId: 'claude-code',
      connected: true,
      accountEmail: 'a@b.com',
    });
    // Recorded against the (host, backend) pair it names — another host's
    // credential is untouched (spec/10 § Backend credentials).
    expect(usePresenceStore.getState().hosts['d1']?.accounts['claude-code']).toEqual({
      hostId: 'd1',
      backendId: 'claude-code',
      connected: true,
      accountEmail: 'a@b.com',
      seq: 1,
    });
    // There is NO account-wide copy of this: a second host reporting itself
    // logged out must leave d1's row exactly as it is.
    fake.receive({
      type: 'host.account',
      hostId: 'd2',
      backendId: 'claude-code',
      connected: false,
      accountEmail: null,
    });
    expect(usePresenceStore.getState().hosts['d1']?.accounts['claude-code']?.connected).toBe(true);
    expect(usePresenceStore.getState().hosts['d2']?.accounts['claude-code']?.connected).toBe(false);
  });

  it('folders.list / folders.updated replace ONE host’s registry, not the account’s', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'folders.list',
      hostId: 'd1',
      roots: ['/srv/patch'],
      recent: ['/tmp/x'],
    });
    fake.receive({ type: 'folders.list', hostId: 'd2', roots: ['/home/tom/p'], recent: [] });
    expect(usePresenceStore.getState().hosts['d1']?.folders).toEqual({
      roots: ['/srv/patch'],
      recent: ['/tmp/x'],
    });
    // A push for one host leaves every other host's list exactly as it is
    // — the same path string on two hosts is two different directories.
    fake.receive({ type: 'folders.updated', hostId: 'd1', roots: [], recent: [] });
    expect(usePresenceStore.getState().hosts['d1']?.folders).toEqual({ roots: [], recent: [] });
    expect(usePresenceStore.getState().hosts['d2']?.folders).toEqual({
      roots: ['/home/tom/p'],
      recent: [],
    });
  });

  it('device.session updates the active-devices map', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'device.session', deviceId: 'dev-1', name: 'kitchen', active: true });
    expect(useVoiceStore.getState().activeDevices).toEqual({ 'dev-1': 'kitchen' });
  });

  it("voice.call tracks another surface's call, drops it on end, and ignores this surface's own", async () => {
    const b64url = (o: unknown) =>
      btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    saveCredential(`${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-1' })}.sig`);
    useVoiceStore.setState({ remoteCalls: {} });
    const { fake } = await connectAndOpen();
    const base = { type: 'voice.call', surfaceKind: 'mobile', chatId: 'c1', startedAt: 5 };
    fake.receive({ ...base, sessionId: 's1', surfaceId: 'phone', active: true });
    fake.receive({ ...base, sessionId: 's2', surfaceId: 'web-1', active: true });
    expect(Object.keys(useVoiceStore.getState().remoteCalls)).toEqual(['s1']);
    fake.receive({ ...base, sessionId: 's1', surfaceId: 'phone', active: false });
    expect(useVoiceStore.getState().remoteCalls).toEqual({});
    clearCredential();
  });

  it("voice.calls replaces the whole list, dropping a call whose end was missed, and skips this surface's own", async () => {
    const b64url = (o: unknown) =>
      btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    saveCredential(`${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-1' })}.sig`);
    const stale = {
      sessionId: 'old',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      chatId: 'c0',
      startedAt: 1,
    };
    useVoiceStore.setState({ remoteCalls: { old: stale } });
    const { fake } = await connectAndOpen();
    const call = { surfaceKind: 'mobile', chatId: 'c1', startedAt: 5 };
    fake.receive({
      type: 'voice.calls',
      calls: [
        { ...call, sessionId: 's1', surfaceId: 'phone' },
        { ...call, sessionId: 's2', surfaceId: 'web-1' },
      ],
    });
    expect(Object.keys(useVoiceStore.getState().remoteCalls)).toEqual(['s1']);
    fake.receive({ type: 'voice.calls', calls: [] });
    expect(useVoiceStore.getState().remoteCalls).toEqual({});
    clearCredential();
  });
});

describe('PatchWs dispatch — incoming call + chime', () => {
  it('chat.call_request raises the incoming-call banner and calls window.focus() in the browser (no desktop bridge)', async () => {
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.call_request',
      callId: 'call-1',
      chatId: 'c1',
      message: 'pick up?',
    });
    expect(useVoiceStore.getState().incomingCall?.callId).toBe('call-1');
    expect(focusSpy).toHaveBeenCalled();
    focusSpy.mockRestore();
  });

  it('chat.call_request uses the desktop bridge requestRaise() instead of window.focus() when present', async () => {
    const requestRaise = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { requestRaise };
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'chat.call_request', callId: 'call-2', chatId: 'c1', message: undefined });
    expect(requestRaise).toHaveBeenCalled();
    expect(focusSpy).not.toHaveBeenCalled();
    focusSpy.mockRestore();
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('chat.call_request plays a chime and swallows a throw from playChime', async () => {
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    class ThrowingAudioContext {
      createOscillator(): never {
        throw new Error('no audio hardware');
      }
    }
    (window as unknown as { AudioContext: unknown }).AudioContext = ThrowingAudioContext;
    const { fake } = await connectAndOpen();
    expect(() =>
      fake.receive({
        type: 'chat.call_request',
        callId: 'call-3',
        chatId: 'c1',
        message: undefined,
      }),
    ).not.toThrow();
    expect(useVoiceStore.getState().incomingCall?.callId).toBe('call-3');
  });

  it('chat.call_request rings the chime at a peak gain of 0.06, rising from and decaying back to the 0.001 floor', async () => {
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    const setValueAtTime = vi.fn();
    const exponentialRampToValueAtTime = vi.fn();
    const start = vi.fn();
    const stop = vi.fn();
    const destination = {};
    const gain = {
      gain: { setValueAtTime, exponentialRampToValueAtTime },
      connect: vi.fn(),
    };
    const osc = {
      frequency: { value: 0 },
      type: '',
      connect: vi.fn(() => gain),
      start,
      stop,
    };
    class RecordingAudioContext {
      currentTime = 0;
      destination = destination;
      createOscillator(): unknown {
        return osc;
      }
      createGain(): unknown {
        return gain;
      }
    }
    (window as unknown as { AudioContext: unknown }).AudioContext = RecordingAudioContext;
    try {
      const { fake } = await connectAndOpen();
      fake.receive({
        type: 'chat.call_request',
        callId: 'call-gain',
        chatId: 'c1',
        message: undefined,
      });

      // Same short single tone as ever: 880Hz sine, attack at +50ms, decay by
      // +600ms, oscillator stopped at +700ms.
      expect(osc.frequency.value).toBe(880);
      expect(osc.type).toBe('sine');
      expect(stop).toHaveBeenCalledWith(0.7);

      // The envelope: floor -> peak -> floor. exponentialRampToValueAtTime
      // cannot target 0, hence the 0.001 floor either side.
      expect(setValueAtTime).toHaveBeenCalledWith(0.001, 0);
      expect(exponentialRampToValueAtTime.mock.calls).toEqual([
        [0.06, 0.05],
        [0.001, 0.6],
      ]);

      // The loudness assertion proper: peak gain is 0.06 and nothing louder.
      // the user reported the old 0.2 as too loud; a future bump must fail here.
      const rampedTo = exponentialRampToValueAtTime.mock.calls.map((c) => c[0] as number);
      const peak = Math.max(...rampedTo);
      expect(peak).toBe(0.06);
      expect(peak).toBeGreaterThan(0.001);
    } finally {
      delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    }
  });

  it('chat.call_winner/timeout clears the banner only when the callId matches', async () => {
    const { fake } = await connectAndOpen();
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    fake.receive({ type: 'chat.call_request', callId: 'call-4', chatId: 'c1', message: undefined });
    expect(useVoiceStore.getState().incomingCall).not.toBeNull();
    // A winner event for a DIFFERENT callId does not clear it.
    fake.receive({ type: 'chat.call_winner', callId: 'other-call', acceptedSurfaceId: 's2' });
    expect(useVoiceStore.getState().incomingCall).not.toBeNull();
    // The matching callId clears it.
    fake.receive({ type: 'chat.call_winner', callId: 'call-4', acceptedSurfaceId: 's2' });
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });

  it('chat.call_timeout clears the banner when the callId matches (no other incoming call active)', async () => {
    const { fake } = await connectAndOpen();
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    fake.receive({ type: 'chat.call_request', callId: 'call-5', chatId: 'c1', message: undefined });
    fake.receive({ type: 'chat.call_timeout', callId: 'call-5' });
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });

  it('chat.call_winner/timeout is a no-op when there is no incoming call at all', async () => {
    const { fake } = await connectAndOpen();
    expect(() =>
      fake.receive({ type: 'chat.call_winner', callId: 'ghost', acceptedSurfaceId: 's' }),
    ).not.toThrow();
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });
});

describe('PatchWs dispatch — permission_request diff routing (Group 19/20)', () => {
  beforeEach(() => {
    useChatStore
      .getState()
      .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/proj' });
  });

  it('an Edit permission request with file_path opens the diff rail from old_string/new_string', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      seq: 1,
      request: {
        tool: 'Edit',
        description: 'Edit a.ts',
        args: { file_path: '/proj/a.ts', old_string: 'old', new_string: 'new' },
      },
    });
    const diff = useUiStore.getState().pendingDiffByChat['c1'];
    expect(diff).toMatchObject({
      requestId: 'r1',
      tool: 'Edit',
      filePath: '/proj/a.ts',
      original: 'old',
      modified: 'new',
    });
  });

  it('a Write permission request with file_path opens the diff rail with empty original + the content', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r2',
      seq: 1,
      request: {
        tool: 'Write',
        description: 'Write b.ts',
        args: { file_path: '/proj/b.ts', content: 'whole file' },
      },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toMatchObject({
      tool: 'Write',
      filePath: '/proj/b.ts',
      original: '',
      modified: 'whole file',
    });
  });

  it('a Write permission request with no `content` field defaults modified to ""', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r2b',
      seq: 1,
      request: { tool: 'Write', description: 'Write b.ts', args: { file_path: '/proj/b.ts' } },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toMatchObject({
      tool: 'Write',
      modified: '',
    });
  });

  it('a NotebookEdit permission request with notebook_path opens the diff rail from old_source/new_source', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r3',
      seq: 1,
      request: {
        tool: 'NotebookEdit',
        description: 'Edit nb',
        args: { notebook_path: '/proj/nb.ipynb', old_source: 'a', new_source: 'b' },
      },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toMatchObject({
      tool: 'NotebookEdit',
      filePath: '/proj/nb.ipynb',
      original: 'a',
      modified: 'b',
    });
  });

  it('a NotebookEdit request with no old_source/new_source defaults both to ""', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r3b',
      seq: 1,
      request: {
        tool: 'NotebookEdit',
        description: 'x',
        args: { notebook_path: '/proj/nb.ipynb' },
      },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toMatchObject({
      tool: 'NotebookEdit',
      original: '',
      modified: '',
    });
  });

  it('an Edit request defaults old_string/new_string to "" when the host omits them', async () => {
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r4',
      seq: 1,
      request: { tool: 'Edit', description: 'x', args: { file_path: '/proj/a.ts' } },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toMatchObject({
      original: '',
      modified: '',
    });
  });

  it('a non-file-edit tool (e.g. Bash) does not open the diff rail', async () => {
    useUiStore.setState({ pendingDiffByChat: {} });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r5',
      seq: 1,
      request: { tool: 'Bash', description: 'run a command', args: { command: 'ls' } },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toBeUndefined();
  });

  it('an Edit request whose args is not an object is ignored (no diff opened)', async () => {
    useUiStore.setState({ pendingDiffByChat: {} });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r6',
      seq: 1,
      request: { tool: 'Edit', description: 'x', args: 'not-an-object' },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toBeUndefined();
  });

  it('an Edit request missing file_path is ignored (falls through every branch)', async () => {
    useUiStore.setState({ pendingDiffByChat: {} });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r7',
      seq: 1,
      request: { tool: 'Edit', description: 'x', args: { old_string: 'a', new_string: 'b' } },
    });
    expect(useUiStore.getState().pendingDiffByChat['c1']).toBeUndefined();
  });
});

describe('PatchWs dispatch — mid-voice permission banner + permission_response echo', () => {
  beforeEach(() => {
    useChatStore
      .getState()
      .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/proj' });
  });

  it('falls back to "Approve <tool>?" when the host omits a description', async () => {
    useVoiceStore.getState().startNote('c1', 'ptt');
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      seq: 1,
      request: { tool: 'Bash', args: { command: 'ls' } },
    });
    expect(useVoiceStore.getState().permission?.summary).toBe('Approve Bash?');
  });

  it('chat.permission_response with no chatId (surface-originated ack) is not dispatched to chatStore', async () => {
    const { fake } = await connectAndOpen();
    const before = useChatStore.getState().chats['c1'];
    expect(() =>
      fake.receive({ type: 'chat.permission_response', requestId: 'r1', approve: true }),
    ).not.toThrow();
    // resolvePermission was never called for c1 (no chatId on the event) — the
    // row is unchanged.
    expect(useChatStore.getState().chats['c1']).toBe(before);
  });

  it('chat.permission_response for a DIFFERENT requestId does not clear the voice banner', async () => {
    useVoiceStore.getState().setPermission({ requestId: 'r1', chatId: 'c1', summary: 'x' });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'other-request',
      approve: true,
    });
    expect(useVoiceStore.getState().permission).not.toBeNull();
  });

  it('chat.permission_response resolves "deny" when `decision` explicitly says so (even if approve is true)', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r8',
      seq: 1,
      request: { tool: 'Bash', args: {}, description: 'x' },
    });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'r8',
      approve: true,
      decision: 'deny',
    });
    const card = useChatStore
      .getState()
      .timelines['c1']!.find((e) => e.kind === 'permission' && e.requestId === 'r8');
    expect(card?.permissionResolved).toBe('deny');
  });

  it('chat.permission_response defaults to "approve" when neither decision nor approve says deny', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r9',
      seq: 1,
      request: { tool: 'Bash', args: {}, description: 'x' },
    });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'r9',
      approve: true,
    });
    const card = useChatStore
      .getState()
      .timelines['c1']!.find((e) => e.kind === 'permission' && e.requestId === 'r9');
    expect(card?.permissionResolved).toBe('approve');
  });

  // spec/14 § Main chat panel — Question prompts. A surface that did not
  // originate an AskUserQuestion's resolution — the spoken yes/no path, a
  // second connected tab — only ever learns about it through this echo, so
  // the answers have to ride along or its card can only say "Answered" with
  // every option blank.
  it('chat.permission_response carries answers through to the resolved card', async () => {
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r10',
      seq: 1,
      request: { tool: 'AskUserQuestion', args: { questions: [] }, description: 'ask' },
    });
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'r10',
      approve: true,
      decision: 'approve_with_edits',
      editedNewString: JSON.stringify({ 'Which library?': 'date-fns' }),
      answers: { 'Which library?': 'date-fns' },
    });
    const card = useChatStore
      .getState()
      .timelines['c1']!.find((e) => e.kind === 'permission' && e.requestId === 'r10');
    expect(card?.permissionResolved).toBe('approve');
    expect(card?.permissionAnswers).toEqual({ 'Which library?': 'date-fns' });
  });
});

describe('PatchWs dispatch — chat.state clearing the voice permission banner', () => {
  it('clears the banner only when it belongs to this chat and activity leaves awaiting-permission', async () => {
    useVoiceStore.getState().setPermission({ requestId: 'r1', chatId: 'c1', summary: 'x' });
    const { fake } = await connectAndOpen();
    // A chat.state for a DIFFERENT chat must not clear it.
    fake.receive({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c2',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 1,
    });
    expect(useVoiceStore.getState().permission).not.toBeNull();
    // Still awaiting-permission for c1 → banner stays.
    fake.receive({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'waiting_for_user', since: 0 },
      lastUpdated: 2,
    });
    expect(useVoiceStore.getState().permission).not.toBeNull();
    // c1 leaves awaiting-permission → banner clears.
    fake.receive({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 3,
    });
    expect(useVoiceStore.getState().permission).toBeNull();
  });

  it('is a no-op when there is no pending voice permission at all', async () => {
    const { fake } = await connectAndOpen();
    expect(() =>
      fake.receive({
        type: 'chat.state',
        permissionMode: 'bypassPermissions' as const,
        chatId: 'c1',
        chatStatus: { state: 'idle', since: 0 },
        lastUpdated: 1,
      }),
    ).not.toThrow();
  });
});

describe('module-level active-ws registry + defaultWsUrl', () => {
  it('getActiveWs()/setActiveWs() round-trip', () => {
    expect(getActiveWs()).toBeNull();
    const ws = new PatchWs('ws://x');
    setActiveWs(ws);
    expect(getActiveWs()).toBe(ws);
    setActiveWs(null);
    expect(getActiveWs()).toBeNull();
  });

  it('defaultWsUrl mounts ws:// on http and wss:// on https, same-origin /ws', () => {
    expect(defaultWsUrl()).toBe(`ws://${window.location.host}/ws`);
  });

  it('defaultWsUrl uses wss:// when served over https', () => {
    const original = window.location;
    Object.defineProperty(window, 'location', {
      value: { ...original, protocol: 'https:', host: original.host },
      configurable: true,
      writable: true,
    });
    expect(defaultWsUrl()).toBe(`wss://${original.host}/ws`);
    Object.defineProperty(window, 'location', {
      value: original,
      configurable: true,
      writable: true,
    });
  });
});

describe('PatchWs dispatch — terminal frames (spec/14 § Terminal)', () => {
  it('routes a terminal stream into the terminal store, not the chat stores', async () => {
    useTerminalStore.getState()._reset();
    useTerminalStore.getState().startSession('c1', '/p', 'sess-1');
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'patch.terminal.ready', sessionId: 'sess-1', cwd: '/p' });
    fake.receive({
      type: 'patch.terminal.output',
      sessionId: 'sess-1',
      stream: 'stdout',
      data: 'cloned\n',
    });
    const session = useTerminalStore.getState().sessions['c1'];
    expect(session?.status).toBe('live');
    expect(session?.chunks[0]?.data).toBe('cloned\n');
    // No toast: terminal output is not an error channel.
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('an exit and an error both land in the session', async () => {
    useTerminalStore.getState()._reset();
    useTerminalStore.getState().startSession('c1', '/p', 'sess-1');
    useTerminalStore.getState().startSession('c2', '/p', 'sess-2');
    const { fake } = await connectAndOpen();
    fake.receive({ type: 'patch.terminal.exit', sessionId: 'sess-1', code: 0, reason: 'closed' });
    fake.receive({
      type: 'patch.terminal.error',
      sessionId: 'sess-2',
      code: 'unknown_session',
      message: 'no such session',
    });
    expect(useTerminalStore.getState().sessions['c1']?.status).toBe('ended');
    expect(useTerminalStore.getState().sessions['c2']?.status).toBe('error');
  });

  it('still renders `too_many_sessions` from a host that has not been updated', async () => {
    // The concurrency cap is gone, but hosts OTA separately from the server,
    // so an out-of-date one can still emit this. It must stay legible rather
    // than being dropped by the strict schema into a silently hanging prompt.
    useTerminalStore.getState()._reset();
    useTerminalStore.getState().startSession('c1', '/p', 'sess-1');
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'patch.terminal.error',
      sessionId: 'sess-1',
      code: 'too_many_sessions',
      message: 'too many terminal sessions open (max 4)',
    });
    expect(useTerminalStore.getState().sessions['c1']?.status).toBe('error');
  });
});

// spec/14 § File browser — live updates.
describe('PatchWs dispatch — agent browser live view and hand-off', () => {
  it('records frames and hand-off state in browserHandoffStore, never in chatStore', async () => {
    useBrowserHandoffStore.getState().reset();
    const before = useChatStore.getState().chats;
    const { fake } = await connectAndOpen();

    fake.receive({
      type: 'patch.browser_view.frame',
      chatId: 'c1',
      tabId: 't1',
      data: 'AAAA',
      width: 100,
      height: 50,
      url: 'https://example.com/',
      title: 'Example',
    });
    fake.receive({
      type: 'patch.browser_handoff.state',
      chatId: 'c1',
      handoffId: 'h1',
      tabId: 't1',
      status: 'waiting',
      reason: 'Sign in',
      startedAt: 1,
    });
    expect(useBrowserHandoffStore.getState().frames['c1']).toMatchObject({
      tabId: 't1',
      width: 100,
    });
    expect(useBrowserHandoffStore.getState().handoffs['c1']).toMatchObject({
      handoffId: 'h1',
      reason: 'Sign in',
    });
    expect(useChatStore.getState().chats).toBe(before);

    fake.receive({
      type: 'patch.browser_handoff.state',
      chatId: 'c1',
      handoffId: 'h1',
      tabId: 't1',
      status: 'ended',
      reason: 'Sign in',
      startedAt: 1,
      outcome: 'done',
    });
    expect(useBrowserHandoffStore.getState().handoffs['c1']).toBeUndefined();
    expect(useUiStore.getState().errors).toHaveLength(0);
  });
});

describe('PatchWs dispatch — host search frames (spec/14 § File browser — search in files)', () => {
  it('routes result/done frames into hostSearchStore', async () => {
    useHostSearchStore.getState().reset();
    useHostSearchStore.getState().start('s1', 'h1', '/proj', 'needle');
    const { fake } = await connectAndOpen();
    fake.receive({
      type: 'patch.host_search.result',
      searchId: 's1',
      matches: [{ path: 'a.ts', line: 1, column: 1, preview: 'needle here' }],
    });
    fake.receive({ type: 'patch.host_search.done', searchId: 's1', ok: true });
    expect(useHostSearchStore.getState().matches).toHaveLength(1);
    expect(useHostSearchStore.getState().status).toBe('done');
    // Not a toast channel, not a chat-timeline event.
    expect(useUiStore.getState().errors).toHaveLength(0);
  });
});

describe('PatchWs dispatch — patch.file_changed (spec/14 § File browser — live updates)', () => {
  it('records the push into uiStore, keyed by chatId, and never reaches chatStore', async () => {
    useUiStore.setState({ lastFileChanged: {} });
    const before = useChatStore.getState().chats;
    const { fake } = await connectAndOpen();

    fake.receive({ type: 'patch.file_changed', chatId: 'c1', path: 'src/a.ts' });

    expect(useUiStore.getState().lastFileChanged['c1']).toMatchObject({ path: 'src/a.ts' });
    // Not a chat-timeline event — chatStore's chats map is untouched.
    expect(useChatStore.getState().chats).toBe(before);
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('a second push for the SAME path still advances the record (distinct seq)', async () => {
    useUiStore.setState({ lastFileChanged: {} });
    const { fake } = await connectAndOpen();

    fake.receive({ type: 'patch.file_changed', chatId: 'c1', path: 'src/a.ts' });
    const first = useUiStore.getState().lastFileChanged['c1'];
    fake.receive({ type: 'patch.file_changed', chatId: 'c1', path: 'src/a.ts' });
    const second = useUiStore.getState().lastFileChanged['c1'];

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second?.seq).toBeGreaterThan(first!.seq);
  });

  it('keeps two chats independent', async () => {
    useUiStore.setState({ lastFileChanged: {} });
    const { fake } = await connectAndOpen();

    fake.receive({ type: 'patch.file_changed', chatId: 'c1', path: 'a.ts' });
    fake.receive({ type: 'patch.file_changed', chatId: 'c2', path: 'b.ts' });

    expect(useUiStore.getState().lastFileChanged['c1']).toMatchObject({ path: 'a.ts' });
    expect(useUiStore.getState().lastFileChanged['c2']).toMatchObject({ path: 'b.ts' });
  });
});

describe('PatchWs — server refuses the hello as too old', () => {
  let originalLocation: Location;
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetWireMismatchReloadForTests();
    usePresenceStore.getState().setUpdateNeeded(null);
    originalLocation = window.location;
    reload = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...originalLocation, reload },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      configurable: true,
      writable: true,
    });
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('reloads once for the current bundle and does not redial', async () => {
    const { fake } = await connectAndOpen();
    fake.close(CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(usePresenceStore.getState().updateNeeded).toBeNull();
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(60_000);
    } finally {
      vi.useRealTimers();
    }
    expect(FakeWS.instances).toHaveLength(1);
  });

  it('a refusal right after a reload does not reload again: it asks for an update', async () => {
    const first = await connectAndOpen();
    first.fake.close(CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
    const second = await connectAndOpen();
    second.fake.close(CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(usePresenceStore.getState().updateNeeded).toBe('bundle');
  });

  it('a desktop shell from before identities still connects, saying who it is like a browser', async () => {
    (window as unknown as { patch: unknown }).patch = {};
    const { fake } = await connectAndOpen();
    expect(fake.sent).toHaveLength(1);
    const hello = JSON.parse(fake.sent[0] as string) as { type: string; deviceId?: string };
    expect(hello.type).toBe('hello');
    expect(hello.deviceId?.length).toBeGreaterThan(0);
    expect(usePresenceStore.getState().updateNeeded).not.toBe('shell');
  });
});
