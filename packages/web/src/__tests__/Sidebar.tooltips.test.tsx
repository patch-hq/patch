// Sidebar tooltip copy — spec/14 § Copy: a tooltip is a short name of a few
// words, in sentence case, never a sentence explaining the control, and a
// control's accessible label never disagrees with it in case or wording.
//
// The sidebar's row tools had drifted into two houses of style — "Archive this
// project" and "Clear selection" beside "unsnooze", "restore", "discard draft".
// This file pins the resolved case so it can't drift back one control at a time.

import { useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { type ChatRow, useChatStore, usePresenceStore, usePreferencesStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

function rowFixture(overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    name: 'a chat',
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: Date.now(),
    ...overrides,
  } as ChatRow;
}

function renderInRouter(): void {
  render(
    <MemoryRouter>
      <Sidebar />
      <ConfirmModal />
    </MemoryRouter>,
  );
}

/** Sentence case: an initial capital, and no trailing explainer clause. */
function expectSentenceCase(el: HTMLElement, expected: string): void {
  const title = el.getAttribute('title');
  expect(title).toBe(expected);
  expect(title?.[0]).toBe(title?.[0]?.toUpperCase());
  expect(title).not.toContain('—');
}

describe('Sidebar — tooltip copy', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    // Sidebar tests share one jsdom window (and its localStorage) across the
    // whole file, so a stale read watermark from a neighbouring test can decide
    // which rows draw. Start each test from a clean one.
    window.localStorage.clear();
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useListViewStore.setState({ filter: 'all', owed: {} });
    useUiStore.setState({ errors: [] });
    useUiStore.getState().setSearchQuery('');
    useUiStore.getState().resolveConfirm(false);
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('titles a row’s archive and pin tools in sentence case, matching their labels', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    renderInRouter();

    // The accessible label may name what is acted on where the tooltip's
    // context makes that redundant, but never disagrees on case (spec/14 § Copy).
    const archive = screen.getByTestId('archive-btn-r1');
    expectSentenceCase(archive, 'Archive');
    expect(archive).toHaveAttribute('aria-label', 'Archive chat');

    const pin = screen.getByTestId('pin-btn-r1');
    expectSentenceCase(pin, 'Pin');
    expect(pin).toHaveAttribute('aria-label', 'Pin chat');
  });

  it('flips to the sentence-case inverse for an archived / pinned row', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r2', pinned: true, pinnedAt: 1 })]);
    renderInRouter();
    expectSentenceCase(screen.getByTestId('pin-btn-r2'), 'Unpin');
  });

  it('titles the selection bar’s controls in sentence case, label matching title', () => {
    useChatStore
      .getState()
      .hydrate([
        rowFixture({ chatId: 'r1', lastUpdated: 200 }),
        rowFixture({ chatId: 'r2', lastUpdated: 100 }),
      ]);
    renderInRouter();
    fireEvent.click(screen.getByTestId('chat-row-r1'), { button: 0 });
    fireEvent.click(screen.getByTestId('chat-row-r2'), { shiftKey: true, button: 0 });

    expectSentenceCase(screen.getByTestId('selection-archive'), 'Archive selected');
    expectSentenceCase(screen.getByTestId('selection-delete'), 'Delete selected');

    const clear = screen.getByTestId('selection-clear');
    expectSentenceCase(clear, 'Clear selection');
    expect(clear).toHaveAttribute('aria-label', 'Clear selection');
  });
});
