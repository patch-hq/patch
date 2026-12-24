// Dictation never shows it is listening before it is: from the press until the
// microphone has delivered its first audio, the composer and the dictation
// session say "starting" (do not talk yet); only then do they say listening.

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
import type { startDictationPreview } from '../lib/dictationPreview.js';

const session = () => useDictationSessionStore.getState().session;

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
  afterEach(() => cleanup());

  it('is starting (dim, no level bar) until the recorder resolves, then listening', async () => {
    let firstFrame!: (r: VoiceRecording) => void;
    const opening = new Promise<VoiceRecording>((r) => (firstFrame = r));
    const preview: typeof startDictationPreview = () => ({
      push: () => {},
      finish: async () => '',
      stop: () => {},
    });
    render(
      <MemoryRouter>
        <Composer
          chatId="c1"
          hostId="d1"
          onSend={() => {}}
          previewFactory={preview}
          recorderFactory={() => opening}
        />
      </MemoryRouter>,
    );
    const mic = screen.getByTestId('voice-note-btn');
    fireEvent.mouseDown(mic);
    fireEvent.mouseUp(mic);

    expect(session()?.phase).toBe('starting');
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
    await waitFor(() => expect(session()?.phase).toBe('listening'));
    expect(mic.className).toContain('active');
    expect(mic.className).not.toContain('starting');
    expect(screen.getByTestId('dictation-level')).toBeInTheDocument();
  });
});
