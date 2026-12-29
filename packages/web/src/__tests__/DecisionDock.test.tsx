// The decision dock (spec/14 § Decision cards): folded to a line, open as one card, answers pressed through the composer.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import type { DecisionView } from '@patch/wire';
import { useChatStore, useComposerDraftStore, useDeckStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { DecisionDock } from '../components/decisions/DecisionDock.js';
import type { Answerer } from '../components/decisions/deckView.js';

const settleDecision = vi.fn();
vi.mock('../api/rest.js', () => ({
  api: { settleDecision: (...a: unknown[]): unknown => settleDecision(...a) },
}));

const yesno: DecisionView = {
  id: 'd1',
  kind: 'yesno',
  title: 'Send the email?',
  context: 'The pot is **£64**.',
  draft: { label: 'Email', text: 'Hi there' },
  createdAt: 1,
};
const choice: DecisionView = {
  id: 'd2',
  kind: 'choice',
  title: 'Colour?',
  options: ['Red', 'Blue'],
  createdAt: 2,
};
const multi: DecisionView = {
  id: 'd3',
  kind: 'choice',
  multi: true,
  title: 'Stores?',
  options: ['A', 'B', 'C'],
  createdAt: 3,
};
const text: DecisionView = { id: 'd4', kind: 'text', title: 'Budget?', createdAt: 4 };
const answer: DecisionView = { id: 'd5', kind: 'answer', title: 'Dates checked', createdAt: 5 };
const todo: DecisionView = {
  id: 'd6',
  kind: 'todo',
  title: 'Things to do',
  items: [{ id: 'i1', text: 'Post the parcel', done: false }],
  createdAt: 6,
};

const send = vi.fn<Answerer['send']>();
const answerer = { current: { send, hasContent: () => false } as Answerer };

function show(cards: DecisionView[], open = true): void {
  useChatStore.setState((s) => ({
    chats: { ...s.chats, c1: { ...s.chats['c1'], chatId: 'c1', decisions: cards } as never },
    timelines: {},
  }));
  // What `chat.state` does when it arrives.
  useDeckStore.getState().received('c1', cards, false);
  if (open && cards[0]) useDeckStore.getState().openCard('c1', cards[0].id);
  render(<DecisionDock chatId="c1" answerer={answerer} />);
}

beforeEach(() => {
  settleDecision.mockReset().mockResolvedValue(undefined);
  send.mockReset().mockReturnValue(true);
  useDeckStore.setState({ decks: {} });
  useComposerDraftStore.setState({ drafts: {} });
});
afterEach(cleanup);

describe('the folded line', () => {
  it('arrives folded and says the question and how many are open', () => {
    show([yesno, choice], false);
    const line = screen.getByRole('button', { name: 'Send the email?, 2 decisions open' });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('decision-card')).toBeNull();
  });

  it('opens on a click, and the fold button folds it again', () => {
    show([yesno], false);
    fireEvent.click(screen.getByTestId('decision-fold'));
    expect(screen.getByTestId('decision-title')).toHaveTextContent('Send the email?');
    fireEvent.click(screen.getByTestId('decision-close'));
    expect(screen.getByTestId('decision-fold')).toBeInTheDocument();
  });

  it('shows nothing with no cards', () => {
    show([]);
    expect(screen.queryByTestId('decision-dock')).toBeNull();
  });
});

describe('answers go through the composer', () => {
  it('a yes/no button answers its card with that label', () => {
    show([yesno]);
    fireEvent.click(screen.getByTestId('decision-yes'));
    return waitFor(() => expect(send).toHaveBeenCalledWith('d1', ['Yes']));
  });

  it('a double click answers once', async () => {
    show([choice]);
    const [red] = screen.getAllByTestId('decision-option');
    fireEvent.click(red!, { detail: 1 });
    fireEvent.click(red!, { detail: 2 });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith('d2', ['Red']);
  });

  it('multi rows toggle, and Send answers with the card’s own picks', async () => {
    show([multi]);
    expect(screen.getByTestId('decision-send')).toBeDisabled();
    const rows = screen.getAllByTestId('decision-option');
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[2]!);
    expect(useDeckStore.getState().decks['c1']?.picks['d3']).toEqual(['A', 'C']);
    fireEvent.click(screen.getByTestId('decision-send'));
    await waitFor(() => expect(send).toHaveBeenCalledWith('d3', undefined));
  });

  it('an emptied draft says so and turns the answers off', () => {
    show([yesno]);
    fireEvent.click(screen.getByTestId('decision-draft-edit'));
    fireEvent.change(screen.getByTestId('decision-draft-input'), { target: { value: ' ' } });
    expect(screen.getByTestId('decision-draft-empty')).toHaveTextContent('The draft is empty.');
    expect(screen.getByTestId('decision-yes')).toBeDisabled();
  });

  it('Got it with nothing typed settles on its own; with words it replies through the composer', async () => {
    show([answer]);
    fireEvent.click(screen.getByTestId('decision-got-it'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd5', { action: 'answer' }),
    );
    expect(send).not.toHaveBeenCalled();
    cleanup();
    useComposerDraftStore.setState({ drafts: { c1: 'thanks' } });
    show([answer]);
    fireEvent.click(screen.getByTestId('decision-got-it'));
    await waitFor(() => expect(send).toHaveBeenCalledWith('d5', undefined));
  });

  it('Nothing to add is off while words are typed, which are the answer', () => {
    useComposerDraftStore.setState({ drafts: { c1: 'about £50' } });
    show([text]);
    expect(screen.getByTestId('decision-nothing')).toBeDisabled();
  });
});

describe('requests of their own', () => {
  it('Dismiss from the menu settles only this card', async () => {
    show([yesno, choice]);
    fireEvent.click(screen.getByTestId('decision-more'));
    fireEvent.click(await screen.findByText(/^Dismiss \(/));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd1', { action: 'dismiss' }),
    );
  });

  it('a tick ticks the item and sends no message', async () => {
    show([todo]);
    fireEvent.click(screen.getByTestId('decision-item-tick'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd6', { action: 'tick', item: 'i1' }),
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe('stepping', () => {
  it('steps with the arrows and says where it is', () => {
    show([yesno, choice]);
    expect(screen.getByTestId('decision-position')).toHaveTextContent('1 of 2');
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(screen.getByTestId('decision-title')).toHaveTextContent('Colour?');
    expect(screen.getByTestId('decision-next')).toBeDisabled();
  });

  it('the position lists every card and jumps to the one picked', () => {
    show([yesno, choice]);
    fireEvent.click(screen.getByTestId('decision-position'));
    const options = screen.getAllByTestId('decision-jump-option');
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    fireEvent.click(options[1]!);
    expect(screen.queryByTestId('decision-jump')).toBeNull();
    expect(screen.getByTestId('decision-title')).toHaveTextContent('Colour?');
    expect(screen.getByTestId('decision-position')).toHaveTextContent('2 of 2');
  });

  it('shows no position for a single card', () => {
    show([yesno]);
    expect(screen.queryByTestId('decision-position')).toBeNull();
  });
});

describe('Dismiss all', () => {
  const menu = (): void => {
    fireEvent.click(screen.getByTestId('decision-more'));
  };

  it('is not offered for a single card', () => {
    show([yesno]);
    menu();
    expect(screen.queryByText('Dismiss all')).toBeNull();
  });

  it('dismisses the cards it counted that are still open, and says why one failed', async () => {
    useUiStore.getState().clearToasts();
    settleDecision.mockImplementation((_chat: string, id: string) =>
      id === 'd3' ? Promise.reject(new Error('no such card')) : Promise.resolve(),
    );
    show([yesno, choice, multi]);
    menu();
    fireEvent.click(screen.getByText('Dismiss all'));
    expect(useUiStore.getState().confirmDialog?.title).toBe('Dismiss all 3?');
    expect(settleDecision).not.toHaveBeenCalled();
    act(() =>
      useChatStore.setState((s) => ({
        chats: { ...s.chats, c1: { ...s.chats['c1'], decisions: [choice, multi, text] } as never },
      })),
    );
    await act(async () => useUiStore.getState().resolveConfirm(true));
    expect(settleDecision.mock.calls).toEqual([
      ['c1', 'd2', { action: 'dismiss' }],
      ['c1', 'd3', { action: 'dismiss' }],
    ]);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});

describe('the keys', () => {
  const press = (key: string, init: KeyboardEventInit = {}): void => {
    fireEvent.keyDown(screen.getByTestId('decision-card'), { key, ...init });
  };

  it('a number presses that answer', async () => {
    show([choice]);
    press('2');
    await waitFor(() => expect(send).toHaveBeenCalledWith('d2', ['Blue']));
  });

  it('a held key is one press', async () => {
    show([choice]);
    press('1');
    press('1', { repeat: true });
    press('1', { repeat: true });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it('⇧→ steps and Esc folds', () => {
    show([yesno, choice]);
    press('ArrowRight', { shiftKey: true });
    expect(screen.getByTestId('decision-title')).toHaveTextContent('Colour?');
    press('Escape');
    expect(screen.getByTestId('decision-fold')).toBeInTheDocument();
  });

  it('keys typed in a field stay in the field', () => {
    show([yesno]);
    fireEvent.click(screen.getByTestId('decision-draft-edit'));
    fireEvent.keyDown(screen.getByTestId('decision-draft-input'), { key: 'Escape' });
    expect(screen.getByTestId('decision-card')).toBeInTheDocument();
  });
});
