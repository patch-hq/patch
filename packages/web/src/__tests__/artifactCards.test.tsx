// A chat.artifact card opens the tab its ref names. A card that names none says so on a disabled
// button and leaves the rest of the chat standing.

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { useChatStore } from '@patch/client';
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
    useChatStore.getState().show('c-unresolved');
  });

  it('a card with a view ref opens a view tab, and a card stamped before refs does too', () => {
    const chatId = 'c-view';
    const store = useChatStore.getState();
    store.applyEvent(
      card(chatId, 1, {
        artifactId: 'view-v1',
        url: '/views/v1',
        ref: { kind: 'view', chatId, viewId: 'v1' },
      }),
    );
    store.applyEvent(card(chatId, 2, { artifactId: 'view-v2', url: '/views/v2' }));
    focusChat(chatId);
    renderChat(chatId);

    for (const chip of screen.getAllByTestId('artifact-chip')) fireEvent.click(chip);

    const layout = useLayoutStore.getState();
    expect(findTab(layout, { kind: 'view', chatId, viewId: 'v1' })).toBeDefined();
    expect(findTab(layout, { kind: 'view', chatId, viewId: 'v2' })).toBeDefined();
  });

  it('a card that names no page is a disabled button with the problem, and the chat renders', () => {
    const chatId = 'c-unresolved';
    useChatStore
      .getState()
      .applyEvent(card(chatId, 1, { artifactId: 'old', url: '/somewhere/else' }));
    focusChat(chatId);
    renderChat(chatId);

    const chip = screen.getByTestId('artifact-chip');
    expect(chip).toBeDisabled();
    expect(chip).toHaveTextContent('Cannot open');
    expect(screen.getByTestId('artifact-card')).toBeDisabled();
  });
});
