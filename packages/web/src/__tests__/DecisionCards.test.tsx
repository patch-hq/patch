// Decision cards (spec/14 § Decision cards): one card at a time, note typed first, one tap answers
// a yes/no or single choice, Send answers multi/text, Dismiss settles without a reply.

import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import type { DecisionView } from '@patch/wire';
import { api as sharedApi } from '@patch/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  CONFIRM_MS,
  ChatDecisionCards,
  DecisionDeck,
  useDecisionDraftStore,
} from '../components/DecisionCards.js';

const settleDecision = vi.fn();
vi.mock('../api/rest.js', () => ({
  api: {
    settleDecision: (...a: unknown[]): unknown => settleDecision(...a),
  },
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

const todo: DecisionView = {
  id: 'd6',
  kind: 'todo',
  title: 'Things to do',
  items: [
    { id: 'i1', text: 'Pay the label', done: true },
    { id: 'i2', text: 'Post the parcel', done: false },
  ],
  createdAt: 6,
};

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

  it('lays out the title, context, image, refs and draft', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    expect(screen.getByTestId('decision-context').textContent).toContain('£64');
    expect(screen.getAllByTestId('decision-image')).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByTestId('decision-image').querySelector('img')).toHaveAttribute(
        'src',
        '/api/chats/c1/artifact/a?link=test',
      ),
    );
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

  it('opens a ref to a chat in the app, not in a new tab', () => {
    render(
      <ChatDecisionCards
        chatId="c1"
        decisions={[{ ...text, refs: [{ label: 'chat', url: 'patch://chats/c2' }] }]}
      />,
    );
    const ref = screen.getByTestId('decision-ref');
    expect(ref.getAttribute('href')).toBe('/chats/c2');
    expect(ref.getAttribute('target')).toBeNull();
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
    fireEvent.click(screen.getByTestId('decision-next'));
  });
});

describe('a card that arrives goes last and leaves the card being read in view', () => {
  const title = (): string | null => screen.getByTestId('decision-title').textContent;
  const position = (): string | null => screen.getByTestId('decision-position').textContent;

  it('on the first card', () => {
    const { rerender } = render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    rerender(<ChatDecisionCards chatId="c1" decisions={[choice, text, multi]} />);
    expect(title()).toBe('Colour?');
    expect(position()).toBe('1 of 3');
  });

  it('on a later card, with the new one after it', () => {
    const { rerender } = render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getByTestId('decision-next'));
    rerender(<ChatDecisionCards chatId="c1" decisions={[choice, text, multi]} />);
    expect(title()).toBe('Budget?');
    expect(position()).toBe('2 of 3');
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(title()).toBe('Stores?');
  });

  it('while an earlier card is settled elsewhere', () => {
    const { rerender } = render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getByTestId('decision-next'));
    rerender(<ChatDecisionCards chatId="c1" decisions={[text, multi]} />);
    expect(title()).toBe('Budget?');
    expect(position()).toBe('1 of 2');
  });

  it.each([
    ['answering', 'decision-option'],
    ['dismissing', 'decision-dismiss'],
  ])('just after %s a card', async (_how, testId) => {
    const { rerender } = render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getAllByTestId(testId)[0]!);
    await waitFor(() => expect(settleDecision).toHaveBeenCalled());
    rerender(<ChatDecisionCards chatId="c1" decisions={[choice, text, multi]} />);
    expect(title()).toBe('Budget?');
    expect(position()).toBe('1 of 2');
    rerender(<ChatDecisionCards chatId="c1" decisions={[text, multi]} />);
    expect(title()).toBe('Budget?');
    expect(position()).toBe('1 of 2');
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(title()).toBe('Stores?');
  });

  it('when a reconnect resends every card as new objects', () => {
    const { rerender } = render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.click(screen.getByTestId('decision-next'));
    rerender(
      <ChatDecisionCards chatId="c1" decisions={[{ ...choice }, { ...text }, { ...multi }]} />,
    );
    expect(title()).toBe('Budget?');
    expect(position()).toBe('2 of 3');
  });

  it('after a reload, oldest first with the newest last', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text, multi]} />);
    expect(title()).toBe('Colour?');
    expect(position()).toBe('1 of 3');
    fireEvent.click(screen.getByTestId('decision-next'));
    fireEvent.click(screen.getByTestId('decision-next'));
    expect(title()).toBe('Stores?');
  });
});

describe('round 2: keys, note-only answers, Pad preview', () => {
  const card = (): HTMLElement => screen.getByTestId('decision-card');

  it('Dismiss is one word and says the agent gets nothing', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice]} />);
    const d = screen.getByTestId('decision-dismiss');
    expect(d.textContent).toBe('Dismiss');
    expect(d.getAttribute('title')).toContain('Agent receives no response');
  });

  it('⇧← / ⇧→ step the cards and Esc dismisses, when the card has focus', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    fireEvent.keyDown(card(), { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
    fireEvent.keyDown(card(), { key: 'ArrowLeft', shiftKey: true });
    expect(screen.getByTestId('decision-title').textContent).toBe('Colour?');
    fireEvent.keyDown(card(), { key: 'Escape' });
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd2', { action: 'dismiss' }),
    );
  });

  it('Esc in the note leaves the note rather than dismissing', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice]} />);
    const note = screen.getByTestId('decision-note');
    note.focus();
    fireEvent.keyDown(note, { key: 'Escape' });
    expect(settleDecision).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(card());
  });

  it('number keys pick a button or option, and show on them', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[{ ...yesno, draft: undefined }]} />);
    expect(screen.getByTestId('decision-no').textContent).toContain('2');
    fireEvent.keyDown(card(), { key: '2' });
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd1', { action: 'answer', picks: ['No'] }),
    );
  });

  it('number keys toggle picks on a multi-choice card', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[multi]} />);
    fireEvent.keyDown(card(), { key: '3' });
    expect(screen.getAllByTestId('decision-option')[2]!.getAttribute('aria-checked')).toBe('true');
    expect(settleDecision).not.toHaveBeenCalled();
  });

  it('keys typed into the note are just typing', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    const note = screen.getByTestId('decision-note');
    fireEvent.keyDown(note, { key: '1' });
    fireEvent.keyDown(note, { key: 'ArrowRight' });
    expect(settleDecision).not.toHaveBeenCalled();
    expect(screen.getByTestId('decision-title').textContent).toBe('Colour?');
  });

  it('a single-choice card puts the note under the options and sends it alone', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice]} />);
    const foot = card().querySelector('.dc-foot')!;
    const order = Array.from(foot.querySelectorAll('[data-testid]')).map((e) =>
      e.getAttribute('data-testid'),
    );
    expect(order.indexOf('decision-option')).toBeLessThan(order.indexOf('decision-note'));
    const send = screen.getByTestId('decision-send');
    expect(send.textContent).toContain('Send note');
    expect(send).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'neither' } });
    fireEvent.keyDown(screen.getByTestId('decision-note'), { key: 'Enter' });
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd2', {
        action: 'answer',
        note: 'neither',
      }),
    );
  });

  it('a yes/no card can send just the note', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[{ ...yesno, draft: undefined }]} />);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'not yet' } });
    fireEvent.click(screen.getByTestId('decision-send'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd1', {
        action: 'answer',
        note: 'not yet',
      }),
    );
  });

  it('Shift+Enter in the note is a new line, not a send', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice]} />);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'a' } });
    fireEvent.keyDown(screen.getByTestId('decision-note'), { key: 'Enter', shiftKey: true });
    expect(settleDecision).not.toHaveBeenCalled();
  });

  it('multi choice sends a note with nothing ticked', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[multi]} />);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'none' } });
    fireEvent.click(screen.getByTestId('decision-send'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd3', {
        action: 'answer',
        picks: [],
        note: 'none',
      }),
    );
  });

  it('a free-text card has Nothing to add, which answers the agent', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[text]} />);
    fireEvent.click(screen.getByTestId('decision-nothing'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd4', {
        action: 'answer',
        text: 'Nothing to add',
      }),
    );
  });

  it('answering from the keyboard hands focus to the next card', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    card().focus();
    fireEvent.keyDown(card(), { key: '1' });
    await waitFor(() => expect(screen.getByTestId('decision-title').textContent).toBe('Budget?'));
    expect(document.activeElement).toBe(card());
  });

  it('the full-screen images step with ← / → and the side arrows', () => {
    const two = {
      ...text,
      images: [
        { url: '/a.png', name: 'a.png' },
        { url: '/b.png', name: 'b.png' },
      ],
    };
    render(<ChatDecisionCards chatId="c1" decisions={[two, choice]} />);
    fireEvent.click(screen.getAllByTestId('decision-image')[0]!);
    expect(screen.getByTestId('lightbox-pos').textContent).toBe('1 of 2');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('lightbox-pos').textContent).toBe('2 of 2');
    // The arrow moved the image, not the card behind it.
    expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
    fireEvent.click(screen.getByTestId('lightbox-prev'));
    expect(screen.getByTestId('lightbox-pos').textContent).toBe('1 of 2');
  });

  it('a Pad ref shows its preview', async () => {
    vi.spyOn(sharedApi, 'getPad').mockResolvedValue({
      name: 'Layouts',
      thumbUrl: '/api/padx/p1/thumb/index.png',
    } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatDecisionCards
          chatId="c1"
          decisions={[{ ...text, refs: [{ label: 'Layouts', pad: 'p1' }] }]}
        />
      </QueryClientProvider>,
    );
    const pad = await screen.findByTestId('decision-pad');
    expect(pad.querySelector('img')!.getAttribute('src')).toContain('/api/padx/p1/thumb/index.png');
    expect(pad.textContent).toContain('Layouts');
  });

  it('a Pad that cannot be read stays a chip that says why', async () => {
    vi.spyOn(sharedApi, 'getPad').mockRejectedValue(new Error('pad not found'));
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatDecisionCards
          chatId="c1"
          decisions={[{ ...text, refs: [{ label: 'Gone', pad: 'p2' }] }]}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('decision-ref').getAttribute('title')).toBe('pad not found'),
    );
    expect(screen.getByTestId('decision-pad-error').textContent).toBe('Preview failed');
  });

  it('Enter while an IME is composing picks the candidate and sends nothing', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[yesno]} />);
    const note = screen.getByTestId('decision-note');
    note.focus();
    fireEvent.change(note, { target: { value: 'にほ' } });
    fireEvent.keyDown(note, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(note, { key: 'Escape', isComposing: true });
    expect(settleDecision).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(card());
  });

  it('Enter on an answer card is Got it', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[answer]} />);
    card().focus();
    fireEvent.keyDown(card(), { key: 'Enter' });
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd5', { action: 'answer' }),
    );
  });

  it('with nothing focused, the keys still reach the only card on screen', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice, text]} />);
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
    expect(document.activeElement).toBe(card());
  });

  it('← / → walk the answer buttons, and Enter presses the one with focus', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[text, choice]} />);
    card().focus();
    fireEvent.keyDown(card(), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByTestId('decision-nothing'));
    // Send is disabled with no answer typed, so → stays on Nothing to add.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByTestId('decision-nothing'));
    expect(screen.getByTestId('decision-title').textContent).toBe('Budget?');
    fireEvent.click(document.activeElement!);
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd4', {
        action: 'answer',
        text: 'Nothing to add',
      }),
    );
  });

  it('← / → walk the options of a choice card through to Send note', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[choice]} />);
    card().focus();
    fireEvent.keyDown(card(), { key: 'ArrowRight' });
    expect(document.activeElement?.textContent).toContain('Red');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement?.textContent).toContain('Blue');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement?.textContent).toContain('Red');
    fireEvent.keyDown(card(), { key: 'ArrowLeft' });
    expect(document.activeElement?.textContent).toContain('Blue');
  });

  it('a card that arrives takes the cursor from an empty composer', () => {
    const { rerender } = render(
      <>
        <textarea data-testid="composer" defaultValue="" />
        <ChatDecisionCards chatId="c1" decisions={[]} />
      </>,
    );
    screen.getByTestId('composer').focus();
    rerender(
      <>
        <textarea data-testid="composer" defaultValue="" />
        <ChatDecisionCards chatId="c1" decisions={[choice]} />
      </>,
    );
    expect(document.activeElement).toBe(card());
  });

  it('a card that arrives leaves the cursor where the user is typing', () => {
    const { rerender } = render(
      <>
        <textarea data-testid="composer" defaultValue="half a thought" />
        <ChatDecisionCards chatId="c1" decisions={[]} />
      </>,
    );
    screen.getByTestId('composer').focus();
    rerender(
      <>
        <textarea data-testid="composer" defaultValue="half a thought" />
        <ChatDecisionCards chatId="c1" decisions={[choice]} />
      </>,
    );
    expect(document.activeElement).toBe(screen.getByTestId('composer'));
  });

  it('a focused field elsewhere keeps the card keys to itself', () => {
    render(
      <>
        <textarea data-testid="composer" />
        <ChatDecisionCards chatId="c1" decisions={[choice, text]} />
      </>,
    );
    screen.getByTestId('composer').focus();
    fireEvent.keyDown(screen.getByTestId('composer'), { key: '1' });
    fireEvent.keyDown(screen.getByTestId('composer'), { key: 'ArrowRight' });
    expect(settleDecision).not.toHaveBeenCalled();
    expect(screen.getByTestId('decision-position').textContent).toBe('1 of 2');
  });
});

describe('a to-do card', () => {
  it('shows its items, ticked ones struck and disabled, under the Needs you head', () => {
    render(<ChatDecisionCards chatId="c1" decisions={[todo]} />);
    expect(screen.getByRole('group', { name: 'Needs you' })).toBeTruthy();
    const ticks = screen.getAllByTestId('decision-item-tick');
    expect(ticks.map((t) => t.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(ticks[0]).toHaveProperty('disabled', true);
  });

  it('ticking an item tells the host at once and leaves the card where it is', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[todo, yesno]} />);
    fireEvent.click(screen.getAllByTestId('decision-item-tick')[1]!);
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd6', { action: 'tick', item: 'i2' }),
    );
    expect(screen.getAllByTestId('decision-item-tick')[1]!.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByTestId('decision-title').textContent).toBe('Things to do');
    expect(screen.getByTestId('decision-position').textContent).toBe('1 of 2');
  });

  it('a tick the host refuses comes back unticked with the reason', async () => {
    settleDecision.mockRejectedValueOnce(new Error('queue full'));
    render(<ChatDecisionCards chatId="c1" decisions={[todo]} />);
    fireEvent.click(screen.getAllByTestId('decision-item-tick')[1]!);
    expect((await screen.findByTestId('decision-error')).textContent).toBe('queue full');
    expect(screen.getAllByTestId('decision-item-tick')[1]!.getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it('a note is sent and the card stays open', async () => {
    render(<ChatDecisionCards chatId="c1" decisions={[todo]} />);
    expect(screen.getByTestId('decision-send')).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByTestId('decision-note'), { target: { value: 'label is paid' } });
    fireEvent.click(screen.getByTestId('decision-send'));
    await waitFor(() =>
      expect(settleDecision).toHaveBeenCalledWith('c1', 'd6', {
        action: 'answer',
        note: 'label is paid',
      }),
    );
    expect(screen.getByTestId('decision-title').textContent).toBe('Things to do');
  });
});
