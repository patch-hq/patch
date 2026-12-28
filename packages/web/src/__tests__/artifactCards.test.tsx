// A chat.artifact card opens the tab its ref names. A card that names none says so on a disabled
// button and leaves the rest of the chat standing.

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { newRow, useChatStore } from '@patch/client';
import { findTab } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import type { WireEvent } from '@patch/wire';

function renderChat(chatId: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const card = (chatId: string, seq: number, fields: Record<string, unknown>): WireEvent =>
  ({
    type: 'chat.artifact',
    chatId,
    title: `Card ${seq}`,
    path: `out/${seq}`,
    updatedAt: 1_700_000_000_000,
    seq,
    ...fields,
  }) as WireEvent;

describe('chat.artifact cards', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-view');
    useChatStore.getState().adoptRow(newRow('c-view', 'h1', '/x'));
    useChatStore.getState().show('c-unresolved');
    useChatStore.getState().adoptRow(newRow('c-unresolved', 'h1', '/x'));
  });

  it('a card with a view ref opens a view tab', () => {
    const chatId = 'c-view';
    const store = useChatStore.getState();
    store.applyEvent(
      card(chatId, 1, {
        artifactId: 'view-v1',
        url: '/views/v1',
        ref: { kind: 'view', chatId, viewId: 'v1' },
      }),
    );
    focusChat(chatId);
    renderChat(chatId);

    fireEvent.click(screen.getByTestId('items-chip'));
    for (const row of screen.getAllByTestId('artifact-row')) fireEvent.click(row);

    const layout = useLayoutStore.getState();
    expect(findTab(layout, { kind: 'view', chatId, viewId: 'v1' })).toBeDefined();
  });

  it('a card that names no page is a disabled button with the problem, and the chat renders', () => {
    const chatId = 'c-unresolved';
    useChatStore
      .getState()
      .applyEvent(card(chatId, 1, { artifactId: 'old', url: '/somewhere/else' }));
    focusChat(chatId);
    renderChat(chatId);

    fireEvent.click(screen.getByTestId('items-chip'));
    const row = screen.getByTestId('artifact-row');
    expect(row).toBeDisabled();
    expect(row).toHaveTextContent('Cannot open');
    expect(screen.getByTestId('artifact-card')).toBeDisabled();
  });
});

const artifact = (chatId: string): WireEvent => ({
  type: 'chat.artifact',
  chatId,
  artifactId: 'abc123',
  title: 'Bristol bus times',
  url: `/api/chats/${chatId}/artifact/abc123`,
  path: 'out/buses.html',
  ref: { kind: 'artifact', chatId, artifactId: 'abc123' },
  updatedAt: 1_700_000_000_000,
  seq: 4,
});

describe('artifact card in the transcript', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-art');
    useChatStore.getState().adoptRow(newRow('c-art', 'h1', '/x'));
    useChatStore.getState().show('c-art2');
    useChatStore.getState().adoptRow(newRow('c-art2', 'h1', '/x'));
    useChatStore.getState().show('c-art4');
    useChatStore.getState().adoptRow(newRow('c-art4', 'h1', '/x'));
  });
  afterEach(() => {
    delete (window as unknown as { patch?: unknown }).patch;
    vi.restoreAllMocks();
  });

  it('renders a card with the artifact title and its source file', () => {
    const chatId = 'c-art';
    useChatStore.getState().applyEvent(artifact(chatId));
    focusChat(chatId);

    renderChat(chatId);

    const card = screen.getByTestId('artifact-card');
    expect(card).toHaveTextContent('Bristol bus times');
    expect(card).toHaveTextContent('out/buses.html');
  });

  it('opens the artifact as a tab in the chat group when clicked, on desktop too', () => {
    const chatId = 'c-art2';
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    (window as unknown as { patch?: unknown }).patch = { webTabs: true };
    useChatStore.getState().applyEvent(artifact(chatId));
    focusChat(chatId);

    renderChat(chatId);
    fireEvent.click(screen.getByTestId('artifact-card'));

    expect(open).not.toHaveBeenCalled();
    const tab = findTab(useLayoutStore.getState(), {
      kind: 'artifact',
      chatId,
      artifactId: 'abc123',
    });
    expect(tab).toBeDefined();
  });

  it('republishing the same artifact updates the existing card instead of adding one', () => {
    const chatId = 'c-art4';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId));
    store.applyEvent({ ...artifact(chatId), title: 'Bristol bus times v2', seq: 9 } as WireEvent);
    focusChat(chatId);

    renderChat(chatId);

    const cards = screen.getAllByTestId('artifact-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('Bristol bus times v2');
  });
});
