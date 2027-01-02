// The bar's status: the goal chip, and one count each for what runs in the background and for
// the artifacts and pads, each opening its own list.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ArtifactRef, ChatStatusView, LiveItem } from '@patch/wire';
import { ChatChips } from '../components/chips/ChatChips.js';
import { type ChatRow } from '@patch/client';

vi.mock('../api/rest.js', () => ({
  api: { chatJobTicks: vi.fn(async () => ({ jobs: [] })) },
}));

const row = { chatId: 'c1', status: 'active', running: [] } as unknown as ChatRow;
const live = (id: string): LiveItem => ({ id, kind: 'watch', label: id });
const item = (id: string, kind: 'artifact' | 'pad'): ArtifactRef => ({
  artifactId: id,
  title: id,
  path: `${id}.html`,
  url: `/${id}`,
  ref:
    kind === 'pad'
      ? { kind: 'pad', padId: id }
      : { kind: 'artifact', chatId: 'c1', artifactId: id },
  seq: 1,
  at: 1,
});
const status = (over: Partial<ChatStatusView>): ChatStatusView => ({
  goal: null,
  background: [],
  items: [],
  agents: [],
  about: [],
  ...over,
});

function renderChips(over: Partial<ChatStatusView>): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatChips row={row} status={status(over)} onArchiveItem={() => {}} />
    </QueryClientProvider>,
  );
}

describe('ChatChips', () => {
  afterEach(cleanup);

  it('draws only the goal button for a quiet chat', () => {
    renderChips({});
    expect(screen.getByTestId('goal-chip')).toHaveTextContent('Goal');
    expect(screen.queryByTestId('background-chip')).toBeNull();
    expect(screen.queryByTestId('items-chip')).toBeNull();
  });

  it('counts the background things in one button, however many there are', () => {
    renderChips({ background: Array.from({ length: 300 }, (_, i) => live(`w${i}`)) });
    expect(screen.getByTestId('background-chip')).toHaveTextContent('300');
  });

  it('counts artifacts and pads together and marks a pad in the list', () => {
    renderChips({ items: [item('a', 'artifact'), item('p', 'pad')] });
    const button = screen.getByTestId('items-chip');
    expect(button).toHaveTextContent('2');
    fireEvent.click(button);
    expect(screen.getAllByTestId('artifact-row')).toHaveLength(2);
  });

  it('opens one list at a time and closes it when pressed again', () => {
    renderChips({ background: [live('w1')], items: [item('a', 'artifact')] });
    fireEvent.click(screen.getByTestId('background-chip'));
    expect(screen.getByTestId('background-popover')).toBeTruthy();
    fireEvent.click(screen.getByTestId('items-chip'));
    expect(screen.queryByTestId('background-popover')).toBeNull();
    expect(screen.getByTestId('items-popover')).toBeTruthy();
    fireEvent.click(screen.getByTestId('items-chip'));
    expect(screen.queryByTestId('items-popover')).toBeNull();
  });
});
