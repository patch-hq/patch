// Nothing dictated may be lost (spec/07 § Dictation into the composer — When
// the input is off screen). Leaving the chat mid-dictation used to unmount the
// composer, which took the recording's commit with it: the words were never
// read, or were read into a component that no longer existed. The dictation now
// outlives the composer, shows in the session store (the pop-up's source) and
// its words land in the draft they were dictated into.

import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Composer } from '../components/Composer.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useChatStore, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { reportAccount, clearSharedAccounts } from './presenceHelpers.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { DictationPreviewCallbacks, startDictationPreview } from '../lib/dictationPreview.js';

function makeRec() {
  return {
    onLevel: () => {},
    onPcm: () => {},
    stop: vi.fn(async () => pcm16ToWavBlob(new Int16Array(16000))),
    cancel: vi.fn(),
  };
}

function makePreview() {
  let cbs: DictationPreviewCallbacks | null = null;
  const stop = vi.fn();
  const factory: typeof startDictationPreview = (_chat, callbacks) => {
    cbs = callbacks;
    return { push: () => {}, finish: async () => '', stop };
  };
  return { factory, stop, emit: (t: string) => act(() => cbs?.onPartial(t)) };
}

const session = () => useDictationSessionStore.getState().session;
const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement;

describe('dictation survives leaving the chat', () => {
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
  afterEach(() => cleanup());

  async function startDictating(opts: {
    onValueChange?: (t: string) => void;
    transcribe: (clip: Blob) => Promise<{ transcript: string }>;
  }) {
    const rec = makeRec();
    const preview = makePreview();
    const ui = render(
      <MemoryRouter>
        <Composer
          chatId="c1"
          hostId="d1"
          onSend={() => {}}
          previewFactory={preview.factory}
          recorderFactory={async () => rec as unknown as VoiceRecording}
          transcribeClip={opts.transcribe}
          {...(opts.onValueChange ? { onValueChange: opts.onValueChange } : {})}
        />
      </MemoryRouter>,
    );
    const mic = screen.getByTestId('voice-note-btn');
    fireEvent.mouseDown(mic);
    fireEvent.mouseUp(mic);
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    return { rec, preview, ui };
  }

  it('keeps recording and showing live words after the composer unmounts, then lands the words in the draft', async () => {
    const { rec, preview, ui } = await startDictating({
      transcribe: async () => ({ transcript: 'buy oat milk' }),
    });
    expect(session()?.targetVisible).toBe(true);
    expect(session()?.target).toMatchObject({ kind: 'composer', id: 'c1' });

    ui.unmount();
    // Not dropped: the recording and the live leg are still running, and the
    // session now says its input is off screen (the pop-up appears).
    expect(rec.cancel).not.toHaveBeenCalled();
    expect(preview.stop).not.toHaveBeenCalled();
    expect(session()?.targetVisible).toBe(false);

    preview.emit('buy oat');
    expect(session()?.partial).toBe('buy oat');

    // The pop-up's Keep button.
    act(() => session()!.controls.stop());
    await waitFor(() => expect(useComposerDraftStore.getState().get('c1')).toBe('buy oat milk'));
    expect(session()).toBeNull();
    expect(rec.stop).toHaveBeenCalledOnce();
  });

  it('words that land after the user came back go into the box in front of them', async () => {
    let finishRead!: (r: { transcript: string }) => void;
    const { ui } = await startDictating({
      transcribe: () => new Promise((res) => (finishRead = res)),
    });
    ui.unmount();
    act(() => session()!.controls.stop());
    await waitFor(() => expect(session()?.phase).toBe('transcribing'));

    render(
      <MemoryRouter>
        <Composer chatId="c1" hostId="d1" onSend={() => {}} />
      </MemoryRouter>,
    );
    fireEvent.change(input(), { target: { value: 'Shopping:' } });
    await act(async () => finishRead({ transcript: 'oat milk' }));
    await waitFor(() => expect(input().value).toBe('Shopping: oat milk'));
    expect(session()).toBeNull();
  });

  it('a failed read after leaving keeps the whole recording for Try again, and says so', async () => {
    const reads = vi
      .fn<(c: Blob) => Promise<{ transcript: string }>>()
      .mockRejectedValueOnce(new Error('quota'))
      .mockResolvedValue({ transcript: 'remember the vet' });
    const { preview, ui } = await startDictating({ transcribe: reads });
    preview.emit('remember the');
    ui.unmount();
    act(() => session()!.controls.stop());
    await waitFor(() => expect(session()?.error).toBe('Not read: Host refused'));
    expect(useComposerDraftStore.getState().get('c1')).toBe('');
    act(() => session()!.controls.retry!());
    await waitFor(() =>
      expect(useComposerDraftStore.getState().get('c1')).toBe('remember the vet'),
    );
  });

  it('the dictate chord from elsewhere ends a dictation the composer cannot reach, instead of starting a second', async () => {
    const { ui } = await startDictating({ transcribe: async () => ({ transcript: 'x' }) });
    ui.unmount();
    const { composerHotkeyDown, composerHotkeyUp } = await import('../lib/composerMic.js');
    expect(composerHotkeyDown('c2', 1)).toBe(true);
    await waitFor(() => expect(session()?.phase).not.toBe('listening'));
    expect(composerHotkeyUp(2)).toBe(true);
  });
});
