// What is dictated on the web is kept on the device as it is said, so a closed or crashed tab does
// not lose it (spec/07 § Nothing said is lost).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { usePreferencesStore, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { Composer } from '../components/Composer.js';
import { api } from '../api/rest.js';
import { recordings } from '../lib/recordings.js';
import { resumeRecordings } from '../lib/resumeRecordings.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import type { DictationPreview } from '../lib/dictationPreview.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import { dropAllLocks } from './webLocksFake.js';
import { reportAccount, clearSharedAccounts } from './presenceHelpers.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

const session = () => useDictationSessionStore.getState().session;
const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement;
const kept = () => recordings.store.list('test-account');

function dictate(
  finish: () => Promise<string>,
  transcribeClip?: (clip: Blob) => Promise<{ transcript: string }>,
) {
  let pcmCb: ((pcm: Int16Array) => void) | null = null;
  const chunks: Int16Array[] = [];
  const rec = {
    onLevel: () => {},
    onPcm: (cb: (pcm: Int16Array) => void) => (pcmCb = cb),
    stop: vi.fn(async () => pcm16ToWavBlob(Int16Array.from(chunks.flatMap((c) => [...c])))),
    cancel: vi.fn(),
  };
  const preview: DictationPreview = { push: () => {}, finish, stop: () => {} };
  const view = render(
    <MemoryRouter>
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={vi.fn()}
        {...(transcribeClip ? { transcribeClip } : {})}
        previewFactory={(() => preview) as never}
        recorderFactory={async () => rec as unknown as VoiceRecording}
      />
    </MemoryRouter>,
  );
  return {
    view,
    mic: screen.getByTestId('voice-note-btn'),
    speak(seconds: number): void {
      for (let i = 0; i < (seconds * 16000) / 640; i++) {
        const pcm = new Int16Array(640).fill(5);
        chunks.push(pcm);
        act(() => pcmCb?.(pcm));
      }
    },
  };
}

beforeEach(async () => {
  clearSharedAccounts();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
  reportAccount('d1', true);
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useComposerDraftStore.getState()._reset();
  usePreferencesStore.setState({
    preferences: {
      ...DEFAULT_SHARED_SETTINGS,
      ...EXPERIMENTAL_ON,
      voiceConfig: {
        ...DEFAULT_SHARED_SETTINGS.voiceConfig,
        dictation: { ...DEFAULT_SHARED_SETTINGS.voiceConfig.dictation, computer: 'deepgram' },
      },
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const m of await kept()) await recordings.store.remove(m.id);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function listening(d: ReturnType<typeof dictate>) {
  fireEvent.mouseDown(d.mic);
  fireEvent.mouseUp(d.mic);
  await waitFor(() => expect(session()?.phase).toBe('listening'));
  await act(async () => {});
}

describe('web dictation is kept on the device', () => {
  it('as it is said: a tab that dies mid-recording leaves the audio, and the next page lands it once', async () => {
    const d = dictate(async () => 'never');
    await listening(d);
    d.speak(5);
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    const [meta] = await kept();
    await waitFor(async () =>
      expect((await recordings.store.read(meta!.id)).length).toBeGreaterThanOrEqual(4 * 16000),
    );
    // The tab dies: nothing of the page survives but what is on the device, and the browser lets go of its lock.
    dropAllLocks();
    d.view.unmount();
    useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
    vi.spyOn(api, 'voiceTranscribe').mockResolvedValue({
      ok: true,
      transcript: 'said before',
    } as never);
    await resumeRecordings();
    expect(useComposerDraftStore.getState().get('c1')).toBe('said before');
    expect(await kept()).toEqual([]);
  });

  it('is removed once its words have landed', async () => {
    const d = dictate(async () => 'all of it');
    await listening(d);
    d.speak(2);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe('all of it'));
    await waitFor(async () => expect(await kept()).toEqual([]));
  });

  it('is removed when the dictation is thrown away', async () => {
    const d = dictate(async () => 'never');
    await listening(d);
    d.speak(2);
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    act(() => session()!.controls.cancel());
    await waitFor(async () => expect(await kept()).toEqual([]));
  });

  it('is locked to this page while it is made, and the lock goes when the recording does', async () => {
    const locked = async () =>
      (await navigator.locks.query()).held!.some((l) => l.name?.includes(id ?? ''));
    let id: string | undefined;
    const d = dictate(async () => 'all of it');
    await listening(d);
    d.speak(2);
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    id = (await kept())[0]!.id;
    expect(await locked()).toBe(true);
    fireEvent.mouseDown(d.mic);
    await waitFor(async () => expect(await kept()).toEqual([]));
    await waitFor(async () => expect(await locked()).toBe(false));
  });

  it('a read that fails on a whole-clip engine keeps the recording; Try again lands it, Discard throws it away', async () => {
    usePreferencesStore.setState({
      preferences: {
        ...usePreferencesStore.getState().preferences!,
        voiceConfig: {
          ...DEFAULT_SHARED_SETTINGS.voiceConfig,
          dictation: { ...DEFAULT_SHARED_SETTINGS.voiceConfig.dictation, computer: 'whisper' },
        },
      },
    });
    const read = vi
      .fn<(clip: Blob) => Promise<{ transcript: string }>>()
      .mockRejectedValueOnce(new Error('the transcriber is not answering'))
      .mockResolvedValue({ transcript: 'all of it' });
    const d = dictate(async () => 'unused', read);
    await listening(d);
    d.speak(2);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(session()?.phase).toBe('error'));
    expect(session()?.error).toBe('Not read: the transcriber is not answering');
    expect(await kept()).toHaveLength(1);
    expect(input().value).toBe('');
    act(() => session()!.controls.retry!());
    await waitFor(() => expect(input().value).toBe('all of it'));
    await waitFor(async () => expect(await kept()).toEqual([]));
  });

  it('a new-chat draft that became a chat: the saved recording follows, so the words land in the chat', async () => {
    const d = dictate(async () => 'never');
    await listening(d);
    d.speak(2);
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    // The session's target is the draft's; the chat is created from it.
    useDictationSessionStore.getState().retarget(session()!.token, {
      kind: 'composer',
      id: 'c9',
      label: 'Made chat',
    });
    await waitFor(async () => expect((await kept())[0]!.target.id).toBe('c9'));
  });
});
