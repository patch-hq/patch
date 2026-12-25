// Dictation mode (spec/07 § Dictation mode): right-click the composer mic →
// Keep dictating, and it stays open; each finished utterance is sent as its
// own message.
import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import {
  usePresenceStore,
  usePreferencesStore,
  useChatStore,
  useComposerDraftStore,
} from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, act, waitFor } from '@testing-library/react';
import { render } from './renderWithRouter.js';
import { Composer } from '../components/Composer.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { shownPath } from './layoutFixtures.js';
import { reportAccount, clearSharedAccounts } from './presenceHelpers.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { startDictationMode, DictationModeCallbacks } from '../lib/dictationMode.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { startDictationPreview } from '../lib/dictationPreview.js';

describe('composer dictation mode', () => {
  let cb: DictationModeCallbacks;
  let stop: ReturnType<typeof vi.fn>;
  let cancel: ReturnType<typeof vi.fn>;
  let factory: ReturnType<typeof vi.fn>;
  let ready: Promise<void>;

  beforeEach(() => {
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportAccount('d1', true);
    useUiStore.getState().clearToasts();
    stop = vi.fn();
    cancel = vi.fn();
    ready = Promise.resolve();
    factory = vi.fn((_deps, callbacks: DictationModeCallbacks) => {
      cb = callbacks;
      return { ready, stop, cancel };
    });
  });

  const mount = (onSend = vi.fn()) => {
    render(
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={onSend}
        dictationModeFactory={factory as unknown as typeof startDictationMode}
      />,
    );
    return onSend;
  };
  const mic = () => screen.getByTestId('voice-note-btn');
  const keepDictating = (): void => {
    fireEvent.contextMenu(mic(), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText('Keep dictating'));
  };

  it('shows interim words in the input while speaking, and clears them at the end', () => {
    mount();
    keepDictating();
    act(() => cb.onPartial?.('hello wor'));
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('hello wor');
    act(() => cb.onPartial?.(''));
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('');
  });

  it('sends each utterance marked as dictated, so the chat does not jump to the bottom', () => {
    const onSend = mount();
    keepDictating();
    act(() => cb.onText('hello there'));
    expect(onSend).toHaveBeenCalledWith('hello there', { dictated: true });
  });

  it('shows a level bar that follows the mic while dictating, and none before', async () => {
    mount();
    expect(screen.queryByTestId('dictation-level')).toBeNull();
    keepDictating();
    await act(async () => {
      await ready;
    });
    expect(screen.getByTestId('dictation-level').getAttribute('data-level')).toBe('0.00');
    act(() => cb.onLevel?.(1));
    const loud = Number(screen.getByTestId('dictation-level').getAttribute('data-level'));
    expect(loud).toBeGreaterThan(0.5);
    act(() => cb.onLevel?.(0));
    const after = Number(screen.getByTestId('dictation-level').getAttribute('data-level'));
    expect(after).toBeLessThan(loud);
    expect(after).toBeGreaterThan(0);
  });

  it('offers the mode a live-preview opener', () => {
    mount();
    keepDictating();
    expect(factory.mock.calls[0]![0].openPreview).toBeTypeOf('function');
  });

  it('right-click offers it in a menu, and does not start it by itself', () => {
    mount();
    fireEvent.contextMenu(mic(), { clientX: 10, clientY: 10 });
    expect(factory).not.toHaveBeenCalled();
    expect(screen.getByTestId('mic-menu')).toBeInTheDocument();
  });

  it('right-click offers Dictation settings, which opens them and closes the menu', () => {
    render(
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={vi.fn()}
        dictationModeFactory={factory as unknown as typeof startDictationMode}
      />,
    );
    fireEvent.contextMenu(mic(), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText('Dictation settings'));
    expect(shownPath()).toBe('/settings/dictation');
    expect(factory).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mic-menu')).toBeNull();
  });

  it('offers no Voice settings entry when the host gives no way to open them', () => {
    mount();
    fireEvent.contextMenu(mic(), { clientX: 10, clientY: 10 });
    expect(screen.queryByText('Voice settings')).toBeNull();
  });

  it('Keep dictating opens it and shows the status', async () => {
    mount();
    keepDictating();
    await act(async () => {
      await ready;
    });
    expect(factory).toHaveBeenCalledOnce();
    expect(screen.getByTestId('dictation-mode-status').textContent).toBe('Dictating…');
    expect(mic().getAttribute('aria-pressed')).toBe('true');
  });

  it('says Starting… with no level bar until the mic has delivered audio', async () => {
    let heard!: () => void;
    ready = new Promise<void>((r) => (heard = r));
    mount();
    keepDictating();
    const status = screen.getByTestId('dictation-mode-status');
    expect(status.textContent).toBe('Starting…');
    expect(status.getAttribute('data-state')).toBe('starting');
    expect(screen.queryByTestId('dictation-level')).toBeNull();
    expect(mic().className).toContain('starting');
    expect(mic().className).not.toContain('active');
    await act(async () => {
      heard();
      await ready;
    });
    expect(screen.getByTestId('dictation-mode-status').textContent).toBe('Dictating…');
    expect(screen.getByTestId('dictation-level')).toBeInTheDocument();
    expect(mic().className).toContain('active');
  });

  it('cuts utterances at the pause set in Settings', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON, dictationPauseSeconds: 8 },
    });
    mount();
    keepDictating();
    expect(factory.mock.calls[0]![0].segmenter).toEqual({
      silenceMs: 8000,
      threshold: 0.7,
      minSpeechMs: 200,
    });
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
  });

  it('sends each utterance and stays open', () => {
    const onSend = mount();
    keepDictating();
    act(() => cb.onText('first thing'));
    act(() => cb.onText('second thing'));
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[0]![0]).toBe('first thing');
    expect(onSend.mock.calls[1]![0]).toBe('second thing');
    expect(stop).not.toHaveBeenCalled();
    expect(screen.queryByTestId('dictation-mode-status')).not.toBeNull();
  });

  it('shows sending while a transcript is pending', async () => {
    mount();
    keepDictating();
    await act(async () => {
      await ready;
    });
    act(() => cb.onBusy(1));
    expect(screen.getByTestId('dictation-mode-status').getAttribute('data-state')).toBe(
      'transcribing',
    );
  });

  it('a mic click ends it', () => {
    mount();
    keepDictating();
    fireEvent.mouseDown(mic());
    fireEvent.mouseUp(mic());
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('dictation-mode-status')).toBeNull();
  });

  it('Esc ends it', () => {
    mount();
    keepDictating();
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Escape' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(screen.queryByTestId('dictation-mode-status')).toBeNull();
  });

  it('right-click while it is open offers nothing more — the mic click ends it', () => {
    mount();
    keepDictating();
    fireEvent.contextMenu(mic(), { clientX: 10, clientY: 10 });
    expect(screen.queryByTestId('mic-menu')).toBeNull();
    expect(factory).toHaveBeenCalledOnce();
  });

  it('asks the turn check when turn detection is on, and not when it is off', () => {
    mount();
    keepDictating();
    expect(typeof factory.mock.calls[0]![0].turnCheck).toBe('function');
    cleanupUnmount();
    usePreferencesStore.setState({
      preferences: {
        ...DEFAULT_SHARED_SETTINGS,
        ...EXPERIMENTAL_ON,
        dictationTurnDetection: false,
      },
    });
    mount();
    keepDictating();
    expect(factory.mock.calls[1]![0].turnCheck).toBeUndefined();
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
  });

  it('releases the mic on unmount', () => {
    mount();
    keepDictating();
    cleanupUnmount();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('surfaces a mic that cannot open and turns itself off', async () => {
    ready = Promise.reject(new Error('denied'));
    ready.catch(() => {});
    mount();
    keepDictating();
    await act(async () => {
      await ready.catch(() => {});
    });
    expect(screen.queryByTestId('dictation-mode-status')).toBeNull();
    expect(useUiStore.getState().errors.some((t) => toastText(t).includes('denied'))).toBe(true);
  });

  it('surfaces a transcription error', () => {
    mount();
    keepDictating();
    act(() => cb.onError('voice transcription failed: boom'));
    expect(useUiStore.getState().errors.some((t) => toastText(t).includes('boom'))).toBe(true);
  });
});

import { cleanup } from '@testing-library/react';
import { toastText } from './helpers/errorTitle.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';
function cleanupUnmount(): void {
  cleanup();
}

describe('right button never starts a hold recording', () => {
  it('a secondary-button mousedown/up does not start the normal mic', () => {
    const recorderFactory = vi.fn();
    render(<Composer chatId="c1" hostId="d1" onSend={vi.fn()} recorderFactory={recorderFactory} />);
    const mic = screen.getByTestId('voice-note-btn');
    fireEvent.mouseDown(mic, { button: 2 });
    fireEvent.mouseUp(mic, { button: 2 });
    expect(recorderFactory).not.toHaveBeenCalled();
  });
});

const dictationSession = () => useDictationSessionStore.getState().session;

describe('dictation start state', () => {
  beforeEach(() => {
    clearSharedAccounts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportAccount('d1', true);
    useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
    useComposerDraftStore.getState()._reset();
    useUiStore.setState({ errors: [] });
    useChatStore.getState()._reset();
  });

  it('is starting (dim, no level bar) until the recorder resolves, then listening', async () => {
    let firstFrame!: (r: VoiceRecording) => void;
    const opening = new Promise<VoiceRecording>((r) => (firstFrame = r));
    const preview: typeof startDictationPreview = () => ({
      push: () => {},
      finish: async () => '',
      stop: () => {},
    });
    render(
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={() => {}}
        previewFactory={preview}
        recorderFactory={() => opening}
      />,
    );
    const mic = screen.getByTestId('voice-note-btn');
    fireEvent.mouseDown(mic);
    fireEvent.mouseUp(mic);

    expect(dictationSession()?.phase).toBe('starting');
    expect(mic.className).toContain('starting');
    expect(mic.className).not.toContain('active');
    expect(screen.queryByTestId('dictation-level')).toBeNull();

    await act(async () => {
      firstFrame({
        onLevel: () => {},
        onPcm: () => {},
        stop: vi.fn(async () => pcm16ToWavBlob(new Int16Array(16000))),
        cancel: vi.fn(),
      } as unknown as VoiceRecording);
      await opening;
    });
    await waitFor(() => expect(dictationSession()?.phase).toBe('listening'));
    expect(mic.className).toContain('active');
    expect(mic.className).not.toContain('starting');
    expect(screen.getByTestId('dictation-level')).toBeInTheDocument();
  });
});
