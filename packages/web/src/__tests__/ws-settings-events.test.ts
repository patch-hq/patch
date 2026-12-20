// Connection dispatch for the frames the reorganised Settings depends on:
//   - `host.removed` — the server dropped a host from the account (Settings
//     → Hosts → Remove on ANY surface); every surface forgets it.
//   - `memories.changed` — the account's memories changed; an open Memories
//     page reads its list again.
// Driven through a fake WebSocket exactly as ws.test.ts does.

import type { Connection } from '@patch/client';
import { FakeSocket as FakeWS } from '@patch/client/testing';
import { installSocket } from './helpers/fakeSocket.js';
import { createWebConnection } from '../connection/index.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { STORE_BATCH_MS } from '@patch/client';
import { MEMORIES_CHANGED_EVENT } from '../connection/accountEvents.js';
import { setActiveWs } from '../api/ws.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { reportHost } from './presenceHelpers.js';

async function connectAndOpen(): Promise<{ ws: Connection; fake: FakeWS }> {
  const ws = createWebConnection();
  ws.connect();
  await Promise.resolve();
  const fake = FakeWS.instances[FakeWS.instances.length - 1]!;
  fake.open();
  return { ws, fake };
}

beforeEach(() => {
  installSocket();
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

describe('Connection dispatch — host.removed', () => {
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

describe('Connection dispatch — memories.changed', () => {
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

describe('Connection dispatch — chat.error', () => {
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

describe('Connection dispatch — timers.changed', () => {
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
