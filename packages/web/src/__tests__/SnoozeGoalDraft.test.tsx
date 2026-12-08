// "Snooze until complete" on a chat with no goal (spec/04 § Snooze): a goal is drafted from the
// conversation and offered to accept or edit; the snooze is set only after the host has the goal.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SnoozeGoalDraft } from '../components/SnoozeGoalDraft.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';

vi.mock('../api/rest.js', () => ({
  api: {
    draftGoal: vi.fn(),
    setGoal: vi.fn(async () => undefined),
    snoozeChat: vi.fn(async () => undefined),
  },
}));

function seed(): void {
  const r = {
    chatId: 'c1',
    hostId: 'd1',
    name: 'Refactor chat history loading',
    folder: '~/p',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    goal: null,
    snoozedUntil: null,
  } as unknown as ChatRow;
  useChatStore.setState({ chats: { c1: r } });
}

function mount(): void {
  render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <SnoozeGoalDraft />
    </MemoryRouter>,
  );
}

describe('SnoozeGoalDraft', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().closeGoalDraftSnooze();
    vi.mocked(api.draftGoal).mockReset();
    vi.mocked(api.setGoal).mockClear();
    vi.mocked(api.snoozeChat).mockClear();
    seed();
  });

  it('shows the drafted goal for editing, then sets it and snoozes until complete', async () => {
    vi.mocked(api.draftGoal).mockResolvedValue({ goal: 'Finish the refactor' });
    useUiStore.getState().openGoalDraftSnooze('c1');
    mount();
    const input = (await screen.findByTestId('goal-edit-input')) as HTMLTextAreaElement;
    expect(input.value).toBe('Finish the refactor');
    expect(api.snoozeChat).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Finish the refactor and run the tests' } });
    fireEvent.click(screen.getByTestId('goal-edit-save-snooze'));
    await waitFor(() =>
      expect(api.snoozeChat).toHaveBeenCalledWith('c1', 8_640_000_000_000_000, expect.any(String)),
    );
    expect(api.setGoal).toHaveBeenCalledWith('c1', 'Finish the refactor and run the tests');
  });

  it('closes with an error when no goal could be drafted, and snoozes nothing', async () => {
    vi.mocked(api.draftGoal).mockRejectedValue(new Error('no conversation'));
    useUiStore.getState().openGoalDraftSnooze('c1');
    mount();
    await waitFor(() => expect(useUiStore.getState().goalDraftSnooze).toBeNull());
    expect(api.snoozeChat).not.toHaveBeenCalled();
  });

  it('cancelling the editor leaves the chat unsnoozed', async () => {
    vi.mocked(api.draftGoal).mockResolvedValue({ goal: 'Finish the refactor' });
    useUiStore.getState().openGoalDraftSnooze('c1');
    mount();
    await screen.findByTestId('goal-edit-input');
    fireEvent.click(screen.getByTestId('goal-edit-cancel'));
    expect(useUiStore.getState().goalDraftSnooze).toBeNull();
    expect(api.snoozeChat).not.toHaveBeenCalled();
    expect(api.setGoal).not.toHaveBeenCalled();
  });
});
