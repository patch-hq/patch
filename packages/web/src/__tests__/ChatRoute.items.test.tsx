// The chat bar's items button: one count for every artifact and pad, opening the list
// so an earlier artifact is one click away instead of a scroll back to find its card.

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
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

const artifact = (chatId: string, artifactId: string, title: string, seq: number): WireEvent =>
  ({
    type: 'chat.artifact',
    chatId,
    artifactId,
    title,
    url: `/api/chats/${chatId}/artifact/${artifactId}`,
    path: `out/${artifactId}.html`,
    ref: { kind: 'artifact', chatId, artifactId },
    updatedAt: 1_700_000_000_000,
    seq,
  }) as WireEvent;

const openItems = (): void => {
  fireEvent.click(screen.getByTestId('items-chip'));
};

describe('ChatRoute — items button', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    for (const id of [
      'c-bar-empty',
      'c-bar-multi',
      'c-bar-click',
      'c-bar-republish',
      'c-items-many',
      'c-items-archive',
    ]) {
      useChatStore.getState().show(id);
      useChatStore.getState().adoptRow(newRow(id, 'h1', '/x'));
    }
  });
  afterEach(() => {
    delete (window as unknown as { patch?: unknown }).patch;
    vi.restoreAllMocks();
  });

  it('shows no button for a chat that has published nothing', () => {
    const chatId = 'c-bar-empty';
    focusChat(chatId);
    renderChat(chatId);
    expect(screen.queryByTestId('items-chip')).not.toBeInTheDocument();
  });

  it('counts every artifact in one button and lists them newest first', () => {
    const chatId = 'c-bar-multi';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a2', 'Garden plan', 2));
    focusChat(chatId);
    renderChat(chatId);

    expect(screen.getByTestId('items-chip')).toHaveTextContent('2');
    openItems();
    const rows = screen.getAllByTestId('artifact-row');
    expect(rows[0]).toHaveTextContent('Garden plan');
    expect(rows[1]).toHaveTextContent('Bristol bus times');
  });

  it('clicking an earlier row opens that artifact', () => {
    const chatId = 'c-bar-click';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a2', 'Garden plan', 2));
    focusChat(chatId);
    renderChat(chatId);
    openItems();
    fireEvent.click(screen.getAllByTestId('artifact-row')[1]!);

    expect(
      findTab(useLayoutStore.getState(), { kind: 'artifact', chatId, artifactId: 'a1' }),
    ).toBeDefined();
  });

  it('republishing the same artifact updates its row instead of adding one', () => {
    const chatId = 'c-bar-republish';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times v2', 9));
    focusChat(chatId);
    renderChat(chatId);

    expect(screen.getByTestId('items-chip')).toHaveTextContent('1');
    openItems();
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(1);
    expect(screen.getByTestId('artifact-row')).toHaveTextContent('Bristol bus times v2');
  });

  it('200 artifacts are one button whose list pages 50 at a time', () => {
    const chatId = 'c-items-many';
    const store = useChatStore.getState();
    for (let i = 1; i <= 200; i++) store.applyEvent(artifact(chatId, `a${i}`, `Page ${i}`, i));
    focusChat(chatId);
    renderChat(chatId);

    expect(screen.getByTestId('items-chip')).toHaveTextContent('200');
    openItems();
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(50);
    expect(screen.getAllByTestId('artifact-row')[0]).toHaveTextContent('Page 200');
    fireEvent.click(screen.getByTestId('popover-show-more'));
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(100);
  });

  it('the ✕ on a popover row archives that artifact and it leaves the list', async () => {
    const archived = new Set<string>();
    const archive = vi.spyOn(api, 'archiveChatArtifacts').mockImplementation(async (_c, ids) => {
      ids.forEach((id) => archived.add(id));
      return { ok: true };
    });
    vi.spyOn(api, 'getChatArtifacts').mockImplementation(async (_c, wantArchived = false) => ({
      artifacts: wantArchived
        ? [...archived].map((artifactId) => ({
            artifactId,
            title: artifactId,
            path: `${artifactId}.html`,
            url: `/u/${artifactId}`,
            seq: 1,
            updatedAt: 1,
          }))
        : [],
    }));
    const chatId = 'c-items-archive';
    const store = useChatStore.getState();
    for (let i = 1; i <= 7; i++) store.applyEvent(artifact(chatId, `a${i}`, `Page ${i}`, i));
    focusChat(chatId);

    renderChat(chatId);
    openItems();
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(7);
    fireEvent.click(screen.getAllByTestId('artifact-archive')[0]!);

    expect(archive).toHaveBeenCalledWith(chatId, ['a7']);
    await waitFor(() => expect(screen.getAllByTestId('artifact-row')).toHaveLength(6));
  });
});
