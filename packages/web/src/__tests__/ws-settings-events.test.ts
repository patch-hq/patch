// PatchWs dispatch for the frames the reorganised Settings depends on:
//   - `host.removed` — the server dropped a host from the account (Settings
//     → Hosts → Remove on ANY surface); every surface forgets it.
//   - `memories.changed` — the account's memories changed; an open Memories
//     page reads its list again.
// Driven through a fake WebSocket exactly as ws.test.ts does.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MEMORIES_CHANGED_EVENT, PatchWs, setActiveWs, STORE_BATCH_MS } from '../api/ws.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { reportHost } from './presenceHelpers.js';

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
  close(): void {
    this.readyState = 3;
    this.emit('close', {});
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
  useUiStore.getState().clearToasts();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setActiveWs(null);
});

describe('PatchWs dispatch — host.removed', () => {
  it('drops that host from the presence store and leaves the others', async () => {
    const { ws, fake } = await connectAndOpen();
    reportHost('host-a', { hostName: 'laptop' });
    reportHost('host-b', { hostName: 'beta', runsManager: false });
    fake.receive({ type: 'host.online', hostId: 'host-a' });
    expect(usePresenceStore.getState().hostOnline).toBe(true);

    fake.receive({ type: 'host.removed', hostId: 'host-a' });

    const { hosts, hostOnline } = usePresenceStore.getState();
    expect(hosts['host-a']).toBeUndefined();
    expect(hosts['host-b']?.host?.hostName).toBe('beta');
    expect(hostOnline).toBe(false);
    expect(useUiStore.getState().errors).toHaveLength(0);
    ws.close();
  });

  it('for a host this surface never knew is a quiet no-op', async () => {
    const { ws, fake } = await connectAndOpen();
    reportHost('host-a', { hostName: 'laptop' });
    fake.receive({ type: 'host.removed', hostId: 'host-nope' });
    expect(Object.keys(usePresenceStore.getState().hosts)).toEqual(['host-a']);
    expect(useUiStore.getState().errors).toHaveLength(0);
    ws.close();
  });
});

describe('PatchWs dispatch — memories.changed', () => {
  it('tells an open Memories page to read the list again, and files nothing', async () => {
    const { ws, fake } = await connectAndOpen();
    const heard = vi.fn();
    window.addEventListener(MEMORIES_CHANGED_EVENT, heard);
    fake.receive({ type: 'memories.changed' });
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    window.removeEventListener(MEMORIES_CHANGED_EVENT, heard);
    expect(useUiStore.getState().errors).toHaveLength(0);
    ws.close();
  });
});

describe('PatchWs dispatch — chat.error', () => {
  it('a chat.error with any other code still lands on its chat', async () => {
    vi.useFakeTimers();
    const { ws, fake } = await connectAndOpen();

    fake.receive({
      type: 'chat.error',
      chatId: 'c1',
      seq: 4,
      error: { code: 'folder_not_found', message: 'no such folder: /work/gone' },
    });
    vi.advanceTimersByTime(STORE_BATCH_MS);

    expect(useChatStore.getState().chats['c1']).toBeDefined();
    expect(useChatStore.getState().chats['c1']?.lastSeq).toBe(4);
    expect((useChatStore.getState().timelines['c1'] ?? []).length).toBeGreaterThan(0);
    ws.close();
  });
});

describe('PatchWs dispatch — timers.changed', () => {
  it('replaces the timers list with every live timer', async () => {
    const { useTimersStore } = await import('../stores/timersStore.js');
    const { ws, fake } = await connectAndOpen();
    const t = { id: 'a1', label: 'tea', kind: 'timer', endsAt: 5, totalMs: 1000, state: 'running' };
    fake.receive({ type: 'timers.changed', timers: [t] });
    await vi.waitFor(() =>
      expect(useTimersStore.getState().timers.map((x) => x.id)).toEqual(['a1']),
    );
    fake.receive({ type: 'timers.changed', timers: [] });
    await vi.waitFor(() => expect(useTimersStore.getState().timers).toEqual([]));
    ws.close();
  });
});
