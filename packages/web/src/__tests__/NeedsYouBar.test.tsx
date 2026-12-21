// The standing "Needs you" bar above the composer: it says what the agent
// declared it is blocked on, and is gone once the ask is cleared.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { NeedsYouBar } from '../components/NeedsYouBar.js';
import { useChatStore } from '@patch/client';
import { api } from '@patch/client';
import { goalSetOf } from '@patch/client/testing';
import { mockClientApi } from './mockClientApi.js';

mockClientApi({
  askDone: vi.fn(async () => ({ ok: true })),
  askReject: vi.fn(async () => ({ ok: true })),
});

function seed(statusKind: 'question' | null, statusSummary: string | null, declared: boolean) {
  useChatStore.setState({
    chats: {
      c1: {
        chatId: 'c1',
        statusKind,
        statusSummary,
        statusDeclared: declared,
        chatStatus: { state: declared ? 'waiting_for_user' : 'idle' },
        pendingPermissions: [],
      },
    } as never,
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('NeedsYouBar', () => {
  it('says exactly what the agent declared, with Done', () => {
    seed('question', 'Detach WS3 from the template, or wait for #36728?', true);
    render(<NeedsYouBar chatId="c1" />);
    expect(screen.getByTestId('needs-you-text').textContent).toContain('Detach WS3');
    fireEvent.click(screen.getByTestId('needs-you-done'));
    expect(api.askDone).toHaveBeenCalledWith('c1');
  });

  it('lists each item on its own line, with the goal that needs you', () => {
    seed('question', 'Two questions', true);
    useChatStore.setState((st) => ({
      chats: {
        ...st.chats,
        c1: {
          ...st.chats['c1']!,
          statusItems: ['Video or audio?', 'Cloud or self-hosted?'],
          goalSet: goalSetOf('Ship the calls', { phase: 'needs_you' }),
        } as never,
      },
    }));
    render(<NeedsYouBar chatId="c1" />);
    const lines = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toEqual([
      expect.stringContaining('Video or audio?'),
      expect.stringContaining('Cloud or self-hosted?'),
    ]);
    expect(screen.getByTestId('needs-you-bar')).toHaveTextContent('Goal: Ship the calls');
  });

  it('shows the headline as the one line when the ask lists no items', () => {
    seed('question', 'plug it in', true);
    render(<NeedsYouBar chatId="c1" />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByTestId('needs-you-bar')).not.toHaveTextContent('Goal:');
  });

  it('Reject asks the server to reject the ask', () => {
    seed('question', 'plug it in', true);
    render(<NeedsYouBar chatId="c1" />);
    fireEvent.click(screen.getByTestId('needs-you-reject'));
    expect(api.askReject).toHaveBeenCalledWith('c1');
  });

  it('is gone once the ask is cleared', () => {
    seed('question', 'plug it in', true);
    const { rerender } = render(<NeedsYouBar chatId="c1" />);
    expect(screen.getByTestId('needs-you-bar')).toBeTruthy();
    seed(null, null, false);
    rerender(<NeedsYouBar chatId="c1" />);
    expect(screen.queryByTestId('needs-you-bar')).toBeNull();
  });
});
