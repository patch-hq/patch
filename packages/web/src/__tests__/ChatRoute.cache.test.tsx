// The device's own copy of a transcript (spec/12 § Cold start).
//
// Opening a chat you have opened before paints from here immediately and
// then asks the host only for what is newer. The host stays the record: when
// it says the chat is on a different TRACK than the cache holds, the cache
// is thrown away whole rather than merged into something plausible.
//
// IndexedDB itself is not exercised here (jsdom has none, and the cache
// degrades to a no-op without it, which every other test in this package
// relies on). What is tested is the wiring, which is where the behaviour
// lives.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { WireEvent } from '@patch/wire';

const loadTranscript = vi.fn();
const dropTranscript = vi.fn();
const setBranch = vi.fn();
const trimCache = vi.fn();

vi.mock('../lib/transcriptCache.js', () => ({
  loadTranscript: (...a: unknown[]) => loadTranscript(...a),
  dropTranscript: (...a: unknown[]) => dropTranscript(...a),
  setBranch: (...a: unknown[]) => setBranch(...a),
  trimCache: (...a: unknown[]) => trimCache(...a),
  saveEvents: vi.fn(),
  saveResolution: vi.fn(),
}));
vi.mock('../api/rest.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/rest.js')>();
  return {
    ...actual,
    api: { ...actual.api, markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })) },
  };
});

const { ChatRoute } = await import('../routes/ChatRoute.js');
const { useChatStore } = await import('../stores/chatStore.js');

function hydrate(chatId: string): void {
  useChatStore.getState().hydrate([
    {
      chatId,
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: chatId,
      folder: 'foo',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active' as const,
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 1,
    },
  ]);
}

function renderChat(chatId: string, ws: unknown) {
  return render(
    <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
      <Routes>
        <Route
          path="/chats/:chatId"
          element={<ChatRoute ws={ws as Parameters<typeof ChatRoute>[0]['ws']} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

const msg = (seq: number, content: string): WireEvent =>
  ({ type: 'chat.message', chatId: 'c-cache', seq, role: 'user', content }) as WireEvent;

function fakeWs() {
  const requestHistory = vi.fn();
  const restartHistory = vi.fn();
  const restore = vi.fn();
  return {
    requestHistory,
    restartHistory,
    restore,
    ws: { send() {}, requestHistory, restartHistory, history: { restore } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  loadTranscript.mockResolvedValue(null);
});

describe('the device’s cached transcript', () => {
  it('paints what the device already holds, then asks the host for the rest', async () => {
    loadTranscript.mockResolvedValue({
      events: [msg(0, 'from the cache'), msg(1, 'also cached')],
      branchId: 'c-cache-b0',
      resolutions: [],
      span: { first: 0, last: 1, atStart: true },
    });
    hydrate('c-cache');
    const { ws, requestHistory, restore } = fakeWs();
    renderChat('c-cache', ws);

    await waitFor(() => {
      expect(useChatStore.getState().timelines['c-cache']?.length).toBe(2);
    });
    expect(restore).toHaveBeenCalledWith('c-cache', { first: 0, last: 1, atStart: true });
    expect(requestHistory).toHaveBeenCalledWith('c-cache');
  });

  it('redraws a cached question as answered, with the picks, from the saved resolution', async () => {
    const request = {
      type: 'chat.permission_request',
      chatId: 'c-cache',
      seq: 3,
      requestId: 'r1',
      request: { tool: 'AskUserQuestion', description: 'q', args: {} },
    } as unknown as WireEvent;
    loadTranscript.mockResolvedValue({
      events: [request],
      branchId: null,
      span: { first: 3, last: 3, atStart: false },
      resolutions: [
        {
          chatId: 'c-cache',
          requestId: 'r1',
          steps: [{ decision: 'approve', answers: { Pick: 'Luxon' } }],
        },
      ],
    });
    hydrate('c-cache');
    renderChat('c-cache', fakeWs().ws);
    await waitFor(() => {
      const e = useChatStore.getState().timelines['c-cache']?.[0];
      expect(e?.permissionResolved).toBe('approve');
      expect(e?.permissionAnswers).toEqual({ Pick: 'Luxon' });
    });
    expect(useChatStore.getState().chats['c-cache']?.pendingPermissions).toHaveLength(0);
  });

  it('says it is catching up while the replay is in flight, and stops once it lands', async () => {
    loadTranscript.mockResolvedValue({
      events: [msg(0, 'from the cache')],
      branchId: null,
      resolutions: [],
      span: { first: 0, last: 0, atStart: true },
    });
    hydrate('c-cache');
    const { act, screen } = await import('@testing-library/react');
    renderChat('c-cache', fakeWs().ws);
    await waitFor(() => expect(useChatStore.getState().timelines['c-cache']?.length).toBe(1));

    act(() => useChatStore.getState().setReplaying('c-cache', true));
    expect(await screen.findByTestId('catching-up')).toBeInTheDocument();

    act(() => useChatStore.getState().setReplaying('c-cache', false));
    await waitFor(() => expect(screen.queryByTestId('catching-up')).toBeNull());
  });

  it('shows no catching-up line on a chat the device holds nothing of', async () => {
    hydrate('c-cache');
    const { act, screen } = await import('@testing-library/react');
    renderChat('c-cache', fakeWs().ws);
    act(() => useChatStore.getState().setReplaying('c-cache', true));
    expect(screen.queryByTestId('catching-up')).toBeNull();
  });

  it('still asks the host when the device holds nothing', async () => {
    loadTranscript.mockResolvedValue(null);
    hydrate('c-cache');
    const { ws, requestHistory } = fakeWs();
    renderChat('c-cache', ws);
    await waitFor(() => expect(requestHistory).toHaveBeenCalledWith('c-cache'));
    expect(useChatStore.getState().timelines['c-cache'] ?? []).toHaveLength(0);
  });

  it('throws the cache away when the host says the chat is on a different track', async () => {
    loadTranscript.mockResolvedValue({
      events: [msg(0, 'old track')],
      branchId: 'c-cache-b0',
      resolutions: [],
      span: { first: 0, last: 0, atStart: true },
    });
    hydrate('c-cache');
    const { ws, restartHistory } = fakeWs();
    renderChat('c-cache', ws);
    await waitFor(() => expect(useChatStore.getState().timelines['c-cache']?.length).toBe(1));

    // The host's own word on which branch is live — a fork or an edit.
    useChatStore.getState().applyEvent({
      type: 'chat.branches',
      chatId: 'c-cache',
      activeBranchId: 'c-cache-b1',
      branches: [
        { branchId: 'c-cache-b1', parentBranchId: null, forkFromSeq: null, label: 'main' },
      ],
    } as WireEvent);

    await waitFor(() => expect(dropTranscript).toHaveBeenCalledWith('c-cache'));
    expect(restartHistory).toHaveBeenCalledWith('c-cache');
  });

  it('records the branch the cached events belong to when they agree', async () => {
    loadTranscript.mockResolvedValue(null);
    hydrate('c-cache');
    renderChat('c-cache', fakeWs().ws);
    useChatStore.getState().applyEvent({
      type: 'chat.branches',
      chatId: 'c-cache',
      activeBranchId: 'c-cache-b0',
      branches: [
        { branchId: 'c-cache-b0', parentBranchId: null, forkFromSeq: null, label: 'main' },
      ],
    } as WireEvent);
    await waitFor(() => expect(setBranch).toHaveBeenCalledWith('c-cache', 'c-cache-b0'));
    expect(dropTranscript).not.toHaveBeenCalled();
  });
});
