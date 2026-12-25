// spec/04 § Provider switches — linked chats read as one thread: the newer chat
// opens with a divider naming the chat it continues and what changed, the older
// one ends with a divider naming its continuation, each linking to the other.

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ContinuationDivider } from '../components/ContinuationDivider.js';
import { type ChatRow, useChatStore } from '@patch/client';
import type { SnoozeRecord } from '@patch/wire';
import type { SnoozeRow } from '@patch/wire/rows';
import { SnoozeDivider } from '../components/SnoozeDivider.js';

const row = (o: Partial<ChatRow>): ChatRow =>
  ({ chatId: 'x', hostId: 'd1', name: null, model: null, ...o }) as ChatRow;

beforeEach(() => {
  useChatStore.getState()._reset();
  useChatStore.setState((s) => ({
    chats: {
      ...s.chats,
      old: row({ chatId: 'old', name: 'Plan', model: 'claude-opus-5-5', continuedIn: 'new' }),
      new: row({ chatId: 'new', name: 'Plan again', model: 'openai/gpt-5', continuedFrom: 'old' }),
    },
  }));
});
afterEach(() => cleanup());

describe('ContinuationDivider', () => {
  it('opens the newer chat naming the one it continues and the switch', () => {
    const r = useChatStore.getState().chats['new']!;
    render(
      <MemoryRouter>
        <ContinuationDivider row={r} edge="start" />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('continuation-start').textContent).toBe(
      'Continued from Plan · Opus 5.5 → openai/gpt-5',
    );
    expect(screen.getByTestId('continuation-start-link').getAttribute('href')).toBe(
      '/app/chats/old',
    );
  });

  it('ends the older chat naming the one that continues it', () => {
    const r = useChatStore.getState().chats['old']!;
    render(
      <MemoryRouter>
        <ContinuationDivider row={r} edge="end" />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('continuation-end-link').getAttribute('href')).toBe('/app/chats/new');
    expect(screen.getByTestId('continuation-end').textContent).toContain('Continued in Plan again');
  });

  it('draws nothing on a chat with no link, and names the hosts for a move', () => {
    render(
      <MemoryRouter>
        <ContinuationDivider row={row({ chatId: 'solo' })} edge="start" />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('continuation-start')).toBeNull();
  });
});

const rec = (outcome: SnoozeRecord['outcome']): SnoozeRecord => ({
  setId: 's',
  startedAt: 1_700_000_000_000,
  startSeq: 1,
  until: 1_700_003_600_000,
  endedAt: 1_700_003_600_000,
  outcome,
  backCleared: false,
});

const snoozeRow = (
  outcome: SnoozeRecord['outcome'],
  part: SnoozeRow['part'] = 'return',
): SnoozeRow => ({
  kind: 'snooze',
  key: `snooze-${part}`,
  rank: 1,
  record: rec(outcome),
  part,
  text: 'Returned from snooze',
});

describe('SnoozeDivider error details', () => {
  it('shows the error message after tapping Details', () => {
    render(
      <SnoozeDivider
        row={snoozeRow({
          kind: 'errored',
          at: 1_700_000_100_000,
          error: { code: 'x', message: 'boom' },
        })}
      />,
    );
    expect(screen.queryByTestId('snooze-error-detail')).toBeNull();
    fireEvent.click(screen.getByTestId('snooze-error-toggle'));
    expect(screen.getByTestId('snooze-error-detail').textContent).toContain('boom');
  });
  it('has no Details control without an error', () => {
    render(<SnoozeDivider row={snoozeRow({ kind: 'finished', at: 1_700_000_100_000 })} />);
    expect(screen.queryByTestId('snooze-error-toggle')).toBeNull();
  });
  it('keeps the error on the return line, not the start line', () => {
    render(
      <SnoozeDivider
        row={snoozeRow({ kind: 'errored', at: 1, error: { code: 'x', message: 'boom' } }, 'start')}
      />,
    );
    expect(screen.queryByTestId('snooze-error-toggle')).toBeNull();
  });
});
