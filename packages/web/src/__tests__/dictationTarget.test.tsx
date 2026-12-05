// Where a dictation's words go, and how the pop-up takes the user back there
// (spec/07 § Dictation into the composer — When the input is off screen):
// scrolled out of view counts as off screen, a click on the pop-up returns to
// the input, and a dictation begun on the new-chat screen follows the chat that
// gets created from it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Composer } from '../components/Composer.js';
import { DictationPopup } from '../components/DictationPopup.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import {
  adoptNewChatDictation,
  useDictationSessionStore,
} from '../stores/dictationSessionStore.js';
import { useDraftStore, isKeptDraft } from '../stores/draftStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useChatStore } from '../stores/chatStore.js';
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
  stop: vi.fn(async () => new Blob(['x'], { type: 'audio/wav' })),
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
  useDictationSessionStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  useChatStore.getState()._reset();
});
afterEach(() => cleanup());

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
    const draftId = useDraftStore.getState().create('/work');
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
    await waitFor(() => expect(useDraftStore.getState().get(draftId)?.text).toBe('spoken words'));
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
    const id = useDraftStore.getState().create('/work');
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
  function Where(): React.ReactElement {
    return <div data-testid="where">{useLocation().pathname + useLocation().search}</div>;
  }
  function popup() {
    return render(
      <MemoryRouter initialEntries={['/elsewhere']}>
        <DictationPopup />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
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
    expect(screen.getByTestId('where').textContent).toBe('/chats/c1');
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
    expect(screen.getByTestId('where').textContent).toBe('/chats/new?draft=dr%201');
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
    expect(screen.getByTestId('where').textContent).toBe('/elsewhere');
  });

  it('an input on the page but scrolled out of view is scrolled to and focused instead', async () => {
    render(composer());
    await dictate();
    const form = screen.getByTestId('composer');
    const scroll = vi.spyOn(form, 'scrollIntoView');
    const navigate = vi.fn();
    openDictationTarget(session()!.target, navigate);
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByTestId('composer-input'));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('a Pad dictation opens the Pad', () => {
    const open = vi.spyOn(useLayoutStore.getState(), 'openTab').mockReturnValue(true);
    const navigate = vi.fn();
    openDictationTarget({ kind: 'pad', id: 'care', label: 'Care' }, navigate);
    expect(open).toHaveBeenCalledWith({ kind: 'page', page: 'pad', padId: 'care' });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('words with nowhere to go are never silent', () => {
  it('a new-chat draft that was deleted mid-dictation reports the words in the error detail', async () => {
    const draftId = useDraftStore.getState().create('/work');
    const ui = render(
      composer({ chatId: 'new', newChatDraftId: draftId, resolveChatId: async () => 'chat9' }),
    );
    await dictate();
    ui.unmount();
    useDraftStore.getState().remove(draftId);
    act(() => session()!.controls.stop());
    await waitFor(() =>
      expect(useUiStore.getState().errors.some((e) => /spoken words/.test(e.detail ?? ''))).toBe(
        true,
      ),
    );
  });
});
