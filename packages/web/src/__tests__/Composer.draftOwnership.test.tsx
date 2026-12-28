// spec/14 § Composer — the Composer half of "unsent text is owned by its chat":
// it seeds from the chat's stored draft, writes back as you type, drops the
// entry on a successful send, and KEEPS it when a send reports failure so the
// text is still there to retry.

import { usePresenceStore, useComposerDraftStore, useNewChatDraftStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { render } from './renderWithRouter.js';
import { Composer } from '../components/Composer.js';
import { reportAccount } from './presenceHelpers.js';
import { appendToDraft } from '../lib/composerDraftText.js';

function renderComposer(
  chatId: string,
  onSend: (message: string) => void | boolean | Promise<void | boolean>,
) {
  return render(<Composer key={chatId} chatId={chatId} hostId="d1" onSend={onSend} />);
}

describe('Composer — per-chat draft ownership', () => {
  beforeEach(() => {
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportAccount('d1', true);
    window.localStorage.clear();
    useComposerDraftStore.getState()._reset();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('seeds the input from the chat s stored draft on mount', () => {
    useComposerDraftStore.getState().setDraft('c1', 'left here earlier');
    renderComposer('c1', () => {});
    expect(screen.getByTestId('composer-input')).toHaveValue('left here earlier');
  });

  it('writes what is typed back to that chat s entry', () => {
    renderComposer('c1', () => {});
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'typing' } });
    expect(useComposerDraftStore.getState().get('c1')).toBe('typing');
    expect(useComposerDraftStore.getState().get('c2')).toBe('');
  });

  it('a successful send clears the entry', () => {
    const onSend = vi.fn();
    renderComposer('c1', onSend);
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'send me' } });
    fireEvent.submit(screen.getByTestId('composer'));

    expect(onSend).toHaveBeenCalledWith('send me', {});
    expect(useComposerDraftStore.getState().get('c1')).toBe('');
  });

  it('a ⌘↵ send clears the entry too', () => {
    const onSend = vi.fn();
    renderComposer('c1', onSend);
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'send me too' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });

    expect(onSend).toHaveBeenCalled();
    expect(useComposerDraftStore.getState().get('c1')).toBe('');
  });

  it('a send that FAILS keeps the text as this chat s draft', async () => {
    renderComposer('c1', () => Promise.resolve(false));
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'will not land' } });
    fireEvent.submit(screen.getByTestId('composer'));

    await waitFor(() => expect(useComposerDraftStore.getState().get('c1')).toBe('will not land'));
    expect(screen.getByTestId('composer-input')).toHaveValue('will not land');
  });

  describe('server-owned live sync (spec/14 § Composer)', () => {
    /** The edit has been sent, so an update is the server's answer to it rather than an edit still owed. */
    const sent = () => act(() => new Promise<void>((r) => setTimeout(r, 600)));

    it('text sent on another surface empties a FOCUSED composer straight away', () => {
      useComposerDraftStore.getState().applyDraftUpdated('c1', 'synced draft', 1000);
      renderComposer('c1', () => {});
      const input = screen.getByTestId('composer-input');
      expect(input).toHaveValue('synced draft');
      fireEvent.focus(input);
      act(() => {
        useComposerDraftStore.getState().applyDraftCleared('c1', Date.now() + 10_000);
      });
      expect(input).toHaveValue('');
    });

    it('a draft arriving from another surface appears live, with the composer never focused', () => {
      renderComposer('c1', () => {});
      expect(screen.getByTestId('composer-input')).toHaveValue('');
      act(() => {
        useComposerDraftStore.getState().applyDraftUpdated('c1', 'typed elsewhere', Date.now());
      });
      expect(screen.getByTestId('composer-input')).toHaveValue('typed elsewhere');
    });

    it('a focused composer is not clobbered by an incoming update — applied only on blur', async () => {
      renderComposer('c1', () => {});
      const input = screen.getByTestId('composer-input');
      fireEvent.change(input, { target: { value: 'still typing' } });
      fireEvent.focus(input);
      await sent();

      useComposerDraftStore
        .getState()
        .applyDraftUpdated(
          'c1',
          'from another surface',
          Date.now() + 60_000,
          undefined,
          Date.now(),
        );
      expect(input).toHaveValue('still typing');

      fireEvent.blur(input);
      expect(input).toHaveValue('from another surface');
    });

    it('a clear from another surface empties a non-focused composer', async () => {
      useComposerDraftStore.getState().setDraft('c1', 'about to vanish');
      renderComposer('c1', () => {});
      await sent();
      act(() => {
        useComposerDraftStore.getState().applyDraftCleared('c1', Date.now(), undefined, Date.now());
      });
      expect(screen.getByTestId('composer-input')).toHaveValue('');
    });
  });

  describe('written by something other than typing', () => {
    it('insertLine adds a line under the text, even into a focused composer', () => {
      useComposerDraftStore.getState().setDraft('c1', 'first');
      renderComposer('c1', () => {});
      const input = screen.getByTestId('composer-input');
      fireEvent.focus(input);
      act(() => useComposerDraftStore.getState().insertLine('c1', 'second'));
      expect(input).toHaveValue('first\nsecond');
      expect(useComposerDraftStore.getState().get('c1')).toBe('first\nsecond');
    });

    it('replaceDraft swaps the whole text', () => {
      useComposerDraftStore.getState().setDraft('c1', 'old');
      renderComposer('c1', () => {});
      act(() => useComposerDraftStore.getState().replaceDraft('c1', 'new'));
      expect(screen.getByTestId('composer-input')).toHaveValue('new');
    });

    it('appendToDraft joins words onto the chat s draft and onto a new-chat draft', () => {
      useComposerDraftStore.getState().setDraft('c1', 'hello ');
      expect(appendToDraft({ chatId: 'c1' }, 'world')).toBe(true);
      expect(useComposerDraftStore.getState().get('c1')).toBe('hello world');

      const id = useNewChatDraftStore.getState().create('/p');
      expect(appendToDraft({ chatId: 'new', newChatDraftId: id }, 'words')).toBe(true);
      expect(useNewChatDraftStore.getState().drafts[id]?.text).toBe('words');
      expect(appendToDraft({ chatId: 'new', newChatDraftId: 'gone' }, 'lost')).toBe(false);
    });
  });

  it('a new chat composer seeds from and writes to its draft', () => {
    const id = useNewChatDraftStore.getState().create('/p');
    useNewChatDraftStore.getState().update(id, { text: 'seeded' });
    render(<Composer chatId="new" newChatDraftId={id} hostId="d1" onSend={() => {}} />);
    const input = screen.getByTestId('composer-input');
    expect(input).toHaveValue('seeded');
    fireEvent.change(input, { target: { value: 'seeded more' } });
    expect(useNewChatDraftStore.getState().drafts[id]?.text).toBe('seeded more');
  });

  it('editing an earlier turn leaves the chat s draft alone and brings it back afterwards', () => {
    useComposerDraftStore.getState().setDraft('c1', 'my draft');
    const props = { chatId: 'c1', hostId: 'd1', onSend: () => {} };
    const { rerender } = render(<Composer {...props} />);
    const input = screen.getByTestId('composer-input');
    rerender(<Composer {...props} editingTurn={{ text: 'old turn', n: 1, onCancel: () => {} }} />);
    expect(input).toHaveValue('old turn');
    fireEvent.change(input, { target: { value: 'old turn, edited' } });
    expect(useComposerDraftStore.getState().get('c1')).toBe('my draft');
    rerender(<Composer {...props} />);
    expect(input).toHaveValue('my draft');
  });

  it('typing does not reassign the textarea value, so native undo keeps its history', () => {
    renderComposer('c1', () => {});
    const input = screen.getByTestId('composer-input') as HTMLTextAreaElement;
    const proto = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
    const assigned: string[] = [];
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => proto.get!.call(input) as string,
      set: (v: string) => {
        assigned.push(v);
        proto.set!.call(input, v);
      },
    });
    proto.set!.call(input, 'a');
    fireEvent.change(input, { target: { value: 'ab' } });
    expect(assigned).toEqual([]);
  });
});
