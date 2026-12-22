// The chat bar's artifact chips: the newest few as chips, the rest behind "+N",
// so an earlier artifact is one click away instead of a scroll back to find its card.

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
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

describe('ChatRoute — artifact chips', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-bar-empty');
    useChatStore.getState().show('c-bar-multi');
    useChatStore.getState().show('c-bar-click');
    useChatStore.getState().show('c-bar-republish');
    useChatStore.getState().show('c-chips-many');
    useChatStore.getState().show('c-chips-archive');
  });
  afterEach(() => {
    delete (window as unknown as { patch?: unknown }).patch;
    vi.restoreAllMocks();
  });

  it('shows no chips for a chat that has published nothing', () => {
    const chatId = 'c-bar-empty';
    focusChat(chatId);

    renderChat(chatId);

    expect(screen.queryByTestId('artifact-chip')).not.toBeInTheDocument();
  });

  it('shows one chip per published artifact, newest first', () => {
    const chatId = 'c-bar-multi';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a2', 'Garden plan', 2));
    focusChat(chatId);

    renderChat(chatId);

    expect(screen.queryByTestId('artifacts-more')).not.toBeInTheDocument();
    const chips = screen.getAllByTestId('artifact-chip');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent('Garden plan');
    expect(chips[1]).toHaveTextContent('Bristol bus times');
  });

  it('clicking an earlier chip opens that artifact', () => {
    const chatId = 'c-bar-click';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a2', 'Garden plan', 2));
    focusChat(chatId);

    renderChat(chatId);
    const chips = screen.getAllByTestId('artifact-chip');
    fireEvent.click(chips[1]!); // the older one, "Bristol bus times"

    const tab = findTab(useLayoutStore.getState(), {
      kind: 'artifact',
      chatId,
      artifactId: 'a1',
    });
    expect(tab).toBeDefined();
  });

  it('republishing the same artifact updates its chip instead of adding one', () => {
    const chatId = 'c-bar-republish';
    const store = useChatStore.getState();
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times', 1));
    store.applyEvent(artifact(chatId, 'a1', 'Bristol bus times v2', 9));
    focusChat(chatId);

    renderChat(chatId);

    const chips = screen.getAllByTestId('artifact-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent('Bristol bus times v2');
  });
});

describe('ChatRoute — artifact chips, many artifacts', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-bar-empty');
    useChatStore.getState().show('c-bar-multi');
    useChatStore.getState().show('c-bar-click');
    useChatStore.getState().show('c-bar-republish');
    useChatStore.getState().show('c-chips-many');
    useChatStore.getState().show('c-chips-archive');
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('200 artifacts are 5 chips and "+195", whose popover pages the full list', () => {
    const chatId = 'c-chips-many';
    const store = useChatStore.getState();
    for (let i = 1; i <= 200; i++) store.applyEvent(artifact(chatId, `a${i}`, `Page ${i}`, i));
    focusChat(chatId);

    renderChat(chatId);

    expect(screen.getAllByTestId('artifact-chip')).toHaveLength(5);
    expect(screen.getAllByTestId('artifact-chip')[0]).toHaveTextContent('Page 200');
    fireEvent.click(screen.getByTestId('artifacts-more'));
    expect(screen.getByTestId('artifacts-more')).toHaveTextContent('+195');
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(50);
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
    const chatId = 'c-chips-archive';
    const store = useChatStore.getState();
    for (let i = 1; i <= 7; i++) store.applyEvent(artifact(chatId, `a${i}`, `Page ${i}`, i));
    focusChat(chatId);

    renderChat(chatId);
    fireEvent.click(screen.getByTestId('artifacts-more'));
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(7);
    fireEvent.click(screen.getAllByTestId('artifact-archive')[0]!);

    expect(archive).toHaveBeenCalledWith(chatId, ['a7']);
    await waitFor(() => expect(screen.getAllByTestId('artifact-row')).toHaveLength(6));
  });
});
