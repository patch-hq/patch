// spec/14 § Messages — every user and assistant message carries a copy button
// that puts its markdown source on the clipboard.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { type ChatEventEntry, useChatStore, usePresenceStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getChatHistory: vi.fn().mockResolvedValue({ events: [] }),
    mcpApp: vi.fn(async () => ({ hasUi: false })),
    models: vi.fn(async () => ({ models: [] })),
  },
}));

function seedChat(timeline: ChatEventEntry[]): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'c1',
      folder: 'foo',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      lastActivityAt: 0,
    },
  ]);
  const marked = timeline.map((e) => ({ ...e, branchable: true }));
  useChatStore.setState((s) => ({ timelines: { ...s.timelines, c1: marked } }));
}

function renderChat() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/chats/c1']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useChatStore.getState()._reset();
  useUiStore.getState().clearToasts();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
  setActiveWs(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TURNS: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'ask **one**' },
  { seq: 2, kind: 'message', role: 'assistant', content: 'answer\n\n- a\n- b' },
];

describe('message copy button', () => {
  it('is on every user and assistant message', () => {
    seedChat(TURNS);
    renderChat();
    expect(screen.getAllByTestId('msg-copy-trigger')).toHaveLength(2);
  });

  it('sits in the hover strip beside the message time, not in a gutter', () => {
    seedChat([{ seq: 2, kind: 'message', role: 'assistant', content: 'answer', messageAt: 1 }]);
    renderChat();
    const strip = screen.getByTestId('msg-meta');
    expect(strip).toContainElement(screen.getByTestId('msg-copy-trigger'));
    expect(strip).toContainElement(screen.getByTestId('msg-side-thread-trigger'));
    expect(strip).toContainElement(screen.getByTestId('msg-time'));
  });

  it('copies the markdown source and shows a tick', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    seedChat(TURNS);
    renderChat();
    fireEvent.click(screen.getAllByTestId('msg-copy-trigger')[1]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('answer\n\n- a\n- b'));
    await waitFor(() =>
      expect(screen.getAllByTestId('msg-copy-trigger')[1]!.getAttribute('data-state')).toBe(
        'copied',
      ),
    );
  });

  it('says so when the clipboard write fails', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    seedChat(TURNS);
    renderChat();
    fireEvent.click(screen.getAllByTestId('msg-copy-trigger')[0]!);
    await waitFor(() =>
      expect(screen.getAllByTestId('msg-copy-trigger')[0]!.getAttribute('data-state')).toBe(
        'failed',
      ),
    );
  });
});

describe('meta strip host and model', () => {
  it("names the chat's host and model on the agent's lines, not on a line the voice spoke", () => {
    useChatStore.getState()._reset();
    seedChat([
      { seq: 1, kind: 'message', role: 'assistant', content: 'typed', messageAt: 1 },
      {
        seq: 2,
        kind: 'message',
        role: 'assistant',
        content: 'spoken',
        voice: true,
        messageAt: 2,
      },
    ]);
    useChatStore.setState((s) => ({
      chats: { ...s.chats, c1: { ...s.chats['c1']!, model: 'claude-opus-5-5' } },
    }));
    renderChat();
    expect(screen.getAllByTestId('msg-meta-model')).toHaveLength(1);
    expect(screen.getAllByTestId('msg-time')).toHaveLength(2);
  });
});

describe('a voice tool call', () => {
  it('is one box: the call and its result fold into a single row', () => {
    seedChat([
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'mcp__voice__send_to_chat',
        toolArgs: { chat: 'x', message: 'hi' },
        callId: 'voice-tool-1',
      },
      { seq: 2, kind: 'tool_result', callId: 'voice-tool-1', toolResult: 'sent' },
    ]);
    renderChat();
    expect(screen.getAllByTestId('tool-call')).toHaveLength(1);
  });
});

const LINK_TURNS: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'hi' },
  {
    seq: 2,
    kind: 'message',
    role: 'assistant',
    content: 'see [docs](https://example.com/x)',
  },
];

describe('message context menu on a link', () => {
  it('opens the message menu off a link (control)', () => {
    seedChat(LINK_TURNS);
    renderChat();
    fireEvent.contextMenu(screen.getAllByTestId('msg')[1]!);
    expect(screen.getByTestId('msg-context-menu')).toBeInTheDocument();
  });

  it('does not open the message menu, nor cancel the native one, on a link', () => {
    seedChat(LINK_TURNS);
    renderChat();
    const link = screen.getByRole('link', { name: 'docs' });
    const notCancelled = fireEvent.contextMenu(link);
    expect(screen.queryByTestId('msg-context-menu')).not.toBeInTheDocument();
    expect(notCancelled).toBe(true);
  });
});
