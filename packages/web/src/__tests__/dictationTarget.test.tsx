// Where a dictation's words go, and how the pop-up takes the user back there
// (spec/07 § Dictation into the composer — When the input is off screen):
// scrolled out of view counts as off screen, a click on the pop-up returns to
// the input, and a dictation begun on the new-chat screen follows the chat that
// gets created from it.

import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Composer } from '../components/Composer.js';
import { DictationPopup } from '../components/DictationPopup.js';
import {
  adoptNewChatDictation,
  useDictationSessionStore,
} from '../stores/dictationSessionStore.js';
import {
  useChatStore,
  usePresenceStore,
  useNewChatDraftStore,
  isKeptDraft,
  useComposerDraftStore,
} from '@patch/client';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { openDictationTarget } from '../lib/dictationTarget.js';
import { reportAccount, clearSharedAccounts } from './presenceHelpers.js';
import { intersect } from './setup.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { startDictationPreview } from '../lib/dictationPreview.js';

const rec = () => ({
  onLevel: () => {},
  onPcm: () => {},
  stop: vi.fn(async () => pcm16ToWavBlob(new Int16Array(16000))),
  cancel: vi.fn(),
});
const previewFactory: typeof startDictationPreview = () => ({
  push: () => {},
  finish: async () => '',
  stop: () => {},
});
const session = () => useDictationSessionStore.getState().session;

beforeEach(() => {
  clearSharedAccounts();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
  reportAccount('d1', true);
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useUiStore.setState({ errors: [] });
  useChatStore.getState()._reset();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
});
afterEach(() => cleanup());

const shown = () => focusedRef(useLayoutStore.getState());

function composer(props: Record<string, unknown> = {}) {
  return (
    <MemoryRouter>
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={() => {}}
        previewFactory={previewFactory}
        recorderFactory={async () => rec() as unknown as VoiceRecording}
        transcribeClip={async () => ({ transcript: 'spoken words' })}
        {...props}
      />
    </MemoryRouter>
  );
}

async function dictate(): Promise<void> {
  const mic = screen.getByTestId('voice-note-btn');
  fireEvent.mouseDown(mic);
  fireEvent.mouseUp(mic);
  await waitFor(() => expect(session()?.phase).toBe('listening'));
}

describe('scrolled out of view', () => {
  it('shows the pop-up while the composer is on the page but out of view, and hides it when it is back', async () => {
    render(composer());
    await dictate();
    await waitFor(() => expect(session()?.targetVisible).toBe(true));
    await act(async () => {});
    const form = screen.getByTestId('composer');
    act(() => intersect(form, false));
    expect(session()?.targetVisible).toBe(false);
    act(() => intersect(form, true));
    expect(session()?.targetVisible).toBe(true);
  });

  it('a dictation started while the composer is already out of view shows the pop-up at once', async () => {
    render(composer());
    await act(async () => {}); // the observer's first report: on screen
    act(() => intersect(screen.getByTestId('composer'), false));
    await dictate();
    expect(session()?.targetVisible).toBe(false);
  });

  it('coming back to the chat hides the pop-up again', async () => {
    const first = render(composer());
    await dictate();
    first.unmount();
    expect(session()?.targetVisible).toBe(false);
    render(composer());
    await waitFor(() => expect(session()?.targetVisible).toBe(true));
  });
});

describe('new-chat screen', () => {
  const newChat = (onValueChange: (t: string) => void) =>
    composer({
      chatId: 'new',
      newChatDraftId: 'dr1',
      resolveChatId: async () => 'chat9',
      onValueChange,
    });

  it('with no chat created, the words stay in the unsent new-chat draft', async () => {
    const draftId = useNewChatDraftStore.getState().create('/work');
    const ui = render(
      composer({
        chatId: 'new',
        newChatDraftId: draftId,
        resolveChatId: async () => 'chat9',
      }),
    );
    await dictate();
    expect(session()?.target).toMatchObject({ kind: 'composer', id: 'new', draftId });
    ui.unmount();
    act(() => session()!.controls.stop());
    await waitFor(() =>
      expect(useNewChatDraftStore.getState().get(draftId)?.text).toBe('spoken words'),
    );
    expect(useComposerDraftStore.getState().get('chat9')).toBe('');
  });

  it('if a chat is created from it, the words go to that chat’s input', async () => {
    const onValueChange = vi.fn();
    const ui = render(newChat(onValueChange));
    await dictate();
    ui.unmount();
    act(() => adoptNewChatDictation('dr1', 'chat9', 'Created chat'));
    expect(session()?.target).toEqual({ kind: 'composer', id: 'chat9', label: 'Created chat' });
    act(() => session()!.controls.stop());
    await waitFor(() => expect(useComposerDraftStore.getState().get('chat9')).toBe('spoken words'));
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('if the created chat’s composer is open when they land, they go into it', async () => {
    const ui = render(newChat(vi.fn()));
    await dictate();
    ui.unmount();
    act(() => adoptNewChatDictation('dr1', 'chat9', 'Created chat'));
    render(composer({ chatId: 'chat9' }));
    act(() => session()!.controls.stop());
    await waitFor(() =>
      expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe(
        'spoken words',
      ),
    );
  });

  it('adopting leaves a dictation into another input alone', () => {
    useDictationSessionStore
      .getState()
      .begin({ kind: 'composer', id: 'c1', label: 'Other' }, { stop() {}, cancel() {} });
    adoptNewChatDictation('dr1', 'chat9', 'x');
    expect(session()?.target.id).toBe('c1');
  });

  it('the draft being dictated into is not collected while blank', () => {
    const id = useNewChatDraftStore.getState().create('/work');
    expect(isKeptDraft({ id, text: '' })).toBe(false);
    useDictationSessionStore
      .getState()
      .begin(
        { kind: 'composer', id: 'new', draftId: id, label: 'New chat' },
        { stop() {}, cancel() {} },
      );
    expect(isKeptDraft({ id, text: '' })).toBe(true);
  });
});

describe('clicking the pop-up', () => {
  function popup() {
    return render(
      <MemoryRouter>
        <DictationPopup />
      </MemoryRouter>,
    );
  }

  it('takes the user back to the chat the dictation started in', () => {
    popup();
    const token = useDictationSessionStore
      .getState()
      .begin({ kind: 'composer', id: 'c1', label: 'Puppies' }, { stop() {}, cancel() {} });
    act(() => useDictationSessionStore.getState().setVisible(token, false));
    fireEvent.click(screen.getByTestId('dictation-popup-text'));
    expect(shown()).toEqual({ kind: 'chat', chatId: 'c1' });
  });

  it('takes the user back to the new-chat draft it started in', () => {
    popup();
    const token = useDictationSessionStore
      .getState()
      .begin(
        { kind: 'composer', id: 'new', draftId: 'dr 1', label: 'New chat' },
        { stop() {}, cancel() {} },
      );
    act(() => useDictationSessionStore.getState().setVisible(token, false));
    fireEvent.click(screen.getByTestId('dictation-popup-text'));
    expect(shown()).toEqual({ kind: 'newChat', draft: 'dr 1' });
  });

  it('its buttons do not also navigate', () => {
    popup();
    const stop = vi.fn();
    const token = useDictationSessionStore
      .getState()
      .begin({ kind: 'composer', id: 'c1', label: 'Puppies' }, { stop, cancel() {} });
    act(() => useDictationSessionStore.getState().setVisible(token, false));
    fireEvent.click(screen.getByRole('button', { name: 'Keep what was said' }));
    expect(stop).toHaveBeenCalled();
    expect(shown()).toMatchObject({ kind: 'newChat' });
  });

  it('an input on the page but scrolled out of view is scrolled to and focused instead', async () => {
    render(composer());
    await dictate();
    const form = screen.getByTestId('composer');
    const scroll = vi.spyOn(form, 'scrollIntoView');
    openDictationTarget(session()!.target);
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByTestId('composer-input'));
    expect(shown()).toMatchObject({ kind: 'newChat' });
  });

  it('a Pad dictation opens the Pad', () => {
    openDictationTarget({ kind: 'pad', id: 'care', label: 'Care' });
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'pad', padId: 'care' });
  });
});

describe('words with nowhere to go are never silent', () => {
  it('a new-chat draft that was deleted mid-dictation keeps the words in a new draft, and says so', async () => {
    const draftId = useNewChatDraftStore.getState().create('/work');
    const ui = render(
      composer({ chatId: 'new', newChatDraftId: draftId, resolveChatId: async () => 'chat9' }),
    );
    await dictate();
    ui.unmount();
    useNewChatDraftStore.getState().remove(draftId);
    act(() => session()!.controls.stop());
    await waitFor(() =>
      expect(
        Object.values(useNewChatDraftStore.getState().drafts).some((d) =>
          /spoken words/.test(d.text),
        ),
      ).toBe(true),
    );
    expect(useUiStore.getState().errors.some((e) => /new chat draft/.test(e.detail ?? ''))).toBe(
      true,
    );
  });
});
