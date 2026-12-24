// A chat.artifact card opens the tab its ref names. A card that names none says so on a disabled
// button and leaves the rest of the chat standing.

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach } from 'vitest';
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
