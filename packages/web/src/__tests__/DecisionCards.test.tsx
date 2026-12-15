// Decision cards (spec/14 § Decision cards): one card at a time, note typed first, one tap answers
// a yes/no or single choice, Send answers multi/text, Dismiss settles without a reply.

import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import type { DecisionView } from '@patch/wire';
import {
  CONFIRM_MS,
  ChatDecisionCards,
  DecisionDeck,
  useDecisionDraftStore,
} from '../components/DecisionCards.js';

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
  refs: [
    { label: 'Product', url: 'https://example.com/p' },
    { label: 'notes.md', path: 'notes.md' },
  ],
  images: [{ url: '/api/chats/c1/artifact/a', name: 'pot.png' }],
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

beforeEach(() => {
  settleDecision.mockReset();
  settleDecision.mockResolvedValue(undefined);
  useDecisionDraftStore.setState({ drafts: {} });
});
afterEach(cleanup);

describe('ChatDecisionCards', () => {
  it('renders nothing with no open cards', () => {
    const { container } = render(<ChatDecisionCards chatId="c1" decisions={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows one card at a time and steps with the arrows', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno, choice, text]} />);
    expect(screen.getAllByTestId('decision-card')).toHaveLength(1);
    expect(screen.getByTestId('decision-position').textContent).toBe('1 of 3');
    expect(screen.getByTestId('decision-prev')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(screen.getByTestId('decision-title').textContent).toBe('Colour?');
    expect(screen.getByTestId('decision-position').textContent).toBe('2 of 3');
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(screen.getByTestId('decision-next')).toHaveProperty('disabled', true);
  });

  it('lays out the title, context, image, refs and draft', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    expect(screen.getByTestId('decision-context').textContent).toContain('£64');
    expect(screen.getAllByTestId('decision-image')).toHaveLength(1);
    const refs = screen.getAllByTestId('decision-ref');
    expect(refs[0]!.getAttribute('href')).toBe('https://example.com/p');
    expect(refs[0]!.getAttribute('target')).toBe('_blank');
    expect(refs[1]!.textContent).toContain('notes.md');
    expect(screen.getByTestId('decision-draft').textContent).toContain('Hi there');
  });

  it('a yes tap answers with the note and the edited draft', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: ' soon ' } });
    fireEvent.click(screen.getByTestId('decision-draft-edit'));
    fireEvent.change(screen.getByTestId('decision-draft-input'), { target: { value: 'Hello' } });
    expect(screen.getByTestId('decision-draft-edited')).toBeTruthy();
    fireEvent.click(screen.getByTestId('decision-yes'));
    await waitFor(() => expect(settleDecision).toHaveBeenCalled());
    expect(settleDecision).toHaveBeenCalledWith('c1', 'd1', {
      action: 'answer',
      picks: ['Yes'],
      note: 'soon',
      draft: 'Hello',
    });
  });

  it('no sends without a draft when the draft was not edited', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    fireEvent.click(screen.getByTestId('decision-no'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd1', { action: 'answer', picks: ['No'] }),
    );
  });

  it('custom labels replace Yes and No', () => {
    render(
      <ChatDecisionCards chatId="c1" decisions={[{ ...yesno, labels: ['Approve', 'Reject'] }]} />,
    );
    expect(screen.getByTestId('decision-yes').textContent).toContain('Approve');
    expect(screen.getByTestId('decision-no').textContent).toContain('Reject');
  });

  it('a single-choice row answers on tap and moves to the next card', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getAllByTestId('decision-option')[1]!);
    expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd2', {
        action: 'answer',
        picks: ['Blue'],
      }),
    );
  });

  it('multi choice needs a pick before Send', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[multi]} />);
    const send = screen.getByTestId('decision-send');
    expect(send).toHaveProperty('disabled', true);
    const opts = screen.getAllByTestId('decision-option');
    fireEvent.click(opts[0]!);
    fireEvent.click(opts[2]!);
    expect(opts[0]!.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(send);
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd3', {
        action: 'answer',
        picks: ['A', 'C'],
      }),
    );
  });

  it('a text card sends its typed answer, and ⌘↵ sends too', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[text]} />);
    expect(screen.getByTestId('decision-send')).toHaveProperty('disabled', true);
    const note = screen.getByTestId('decision-note');
    fireEvent.change(note, { target: { value: '£40' } });
    fireEvent.keyDown(note, { key: 'Enter', metaKey: true });
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd4', { action: 'answer', text: '£40' }),
    );
  });

  it('an answer card is acknowledged with Got it, carrying a reply when typed', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[answer]} />);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'thanks' } });
    fireEvent.click(screen.getByTestId('decision-got-it'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd5', { action: 'answer', note: 'thanks' }),
    );
  });

  it('Dismiss this one settles only the current card', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getByTestId('decision-dismiss'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd2', { action: 'dismiss' }),
    );
    expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
    expect(screen.getByTestId('decision-position').textContent).toBe('1 of 1');
  });

  it('a failed settle brings the card back with the error', async () => {
    settleDecision.mockRejectedValueOnce(new Error('decision_not_open'));
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getByTestId('decision-dismiss'));
    expect(await screen.findByTestId('decision-error')).toBeTruthy();
    expect(screen.getByTestId('decision-error').textContent).toContain('decision_not_open');
    expect(screen.getByTestId('decision-title').textContent).toBe('Colour?');
  });

  it('keeps a typed note across remounts', () => {
    const { unmount } = render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'half typed' } });
    unmount();
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    expect((screen.getByTestId('decision-note') as HTMLTextAreaElement).value).toBe('half typed');
  });

  it('brings a card back when the host never settles it', async () => {
    vi.useFakeTimers();
    try {
      render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
      fireEvent.click(screen.getByTestId('decision-dismiss'));
      await act(async () => {});
      expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
      await act(async () => {
        vi.advanceTimersByTime(CONFIRM_MS);
      });
      expect(screen.getByTestId('decision-title').textContent).toBe('Colour?');
      expect(screen.getByTestId('decision-error').textContent).toContain('not confirmed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a settled card gone once the host drops it', async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
      fireEvent.click(screen.getByTestId('decision-dismiss'));
      await act(async () => {});
      rerender(<ChatDecisionCards chatId="c1" decisions={[text]} />);
      await act(async () => {
        vi.advanceTimersByTime(CONFIRM_MS);
      });
      expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
      expect(screen.queryByTestId('decision-error')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an emptied draft cannot be approved', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    fireEvent.click(screen.getByTestId('decision-draft-edit'));
    fireEvent.change(screen.getByTestId('decision-draft-input'), { target: { value: '  ' } });
    expect(screen.getByTestId('decision-draft-empty')).toBeTruthy();
    expect(screen.getByTestId('decision-yes')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('decision-yes'));
    expect(settleDecision).not.toHaveBeenCalled();
  });

  it('shows a non-web ref link as a plain label', () => {
    render(
      <ChatDecisionCards
        chatId="c1"
        decisions={[{ ...text, refs: [{ label: 'bad', url: 'javascript:alert(1)' }] }]}
      />,
    );
    const ref = screen.getByTestId('decision-ref');
    expect(ref.tagName).toBe('SPAN');
    expect(ref.getAttribute('href')).toBeNull();
  });

  it('a card from a newer host says it needs a newer Patch', () => {
    render(
      <ChatDecisionCards
        chatId="c1"
        decisions={[{ ...text, kind: 'rating' as DecisionView['kind'] }]}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('newer version');
  });
});

describe('DecisionDeck across chats', () => {
  it('names the chat each card came from', () => {
    render(
      <DecisionDeck
        entries={[
          { chatId: 'c1', chatName: 'christmas', card: choice },
          { chatId: 'c2', chatName: 'garden', card: text },
        ]}
      />,
    );
    expect(screen.getByTestId('decision-chat').textContent).toBe('christmas');
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(screen.getByTestId('decision-chat').textContent).toBe('garden');
  });
});
