// Read aloud: assistant messages carry a read button; read-everything speaks new replies.

import { clearCalls, seedCall } from './helpers/calls.js';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  type ChatEventEntry,
  api,
  useChatStore,
  usePreferencesStore,
  usePresenceStore,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { useReadAloud } from '../lib/readAloud.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getChatHistory: vi.fn().mockResolvedValue({ events: [] }),
  },
}));

let clip: MockInstance<typeof api.ttsClip>;

const setEnabled = (on: boolean): void =>
  usePreferencesStore.setState({
    preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: on },
  });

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
  useChatStore.setState((s) => ({ timelines: { ...s.timelines, c1: timeline } }));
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
  useReadAloud.setState({ speaking: null, loading: false, readAll: false });
  setEnabled(true);
  clip = vi.spyOn(api, 'ttsClip').mockReturnValue(new Promise(() => undefined));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TURNS: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'ask' },
  { seq: 2, kind: 'message', role: 'assistant', content: 'answer **bold**' },
];

const spoken = (): string[] => clip.mock.calls.map((c) => c[1] as string);

const withReply = (content: string): ChatEventEntry[] => [
  ...TURNS,
  { seq: 3, kind: 'message', role: 'assistant', content, messageAt: Date.now() },
];

describe('read aloud', () => {
  it('shows a read button on assistant messages only, and reads plain text', () => {
    seedChat(TURNS);
    renderChat();
    const buttons = screen.getAllByTestId('msg-read-trigger');
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(spoken()).toEqual(['answer bold']);
    expect(screen.getByTestId('msg-read-trigger').getAttribute('data-state')).toBe('loading');
  });

  it('has neither the read button nor the menu item while the feature is off', () => {
    setEnabled(false);
    seedChat(TURNS);
    renderChat();
    expect(screen.queryByTestId('msg-read-trigger')).toBeNull();
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.queryByTestId('head-menu-read-all')).toBeNull();
  });

  it('read everything reads a new reply but not the history', () => {
    useReadAloud.setState({ readAll: true });
    seedChat(TURNS);
    renderChat();
    expect(clip).not.toHaveBeenCalled();
    act(() => {
      useChatStore.setState((s) => ({ timelines: { ...s.timelines, c1: withReply('fresh') } }));
    });
    expect(spoken()).toEqual(['fresh']);
  });

  it('read everything stays quiet while a call is live on the chat', () => {
    useReadAloud.setState({ readAll: true });
    seedCall('c1', { surfaceId: 'phone' });
    seedChat(TURNS);
    renderChat();
    act(() => {
      useChatStore.setState((s) => ({ timelines: { ...s.timelines, c1: withReply('fresh') } }));
    });
    expect(clip).not.toHaveBeenCalled();
    clearCalls();
  });

  it('the ⋯ menu turns read everything on', () => {
    seedChat(TURNS);
    renderChat();
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-read-all'));
    expect(useReadAloud.getState().readAll).toBe(true);
  });
});
