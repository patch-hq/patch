// What is dictated on the web is kept on the device as it is said, so a closed or crashed tab does
// not lose it (spec/07 § Nothing said is lost).

import type React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  ApiError,
  watchHostReturns,
  usePreferencesStore,
  usePresenceStore,
  useComposerDraftStore,
  startRecordingLog,
} from '@patch/client';
import { Composer } from '../components/Composer.js';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { recordings } from '../lib/recordings.js';
import { resumeRecordings } from '../lib/resumeRecordings.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import type { DictationPreview, DictationPreviewCallbacks } from '../lib/dictationPreview.js';
import type { VoiceFailure } from '@patch/wire';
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
  stop?: () => Promise<Blob>,
  props: Partial<React.ComponentProps<typeof Composer>> = {},
) {
  let previewCallbacks!: DictationPreviewCallbacks;
  let pcmCb: ((pcm: Int16Array) => void) | null = null;
  const chunks: Int16Array[] = [];
  const rec = {
    onLevel: () => {},
    onPcm: (cb: (pcm: Int16Array) => void) => (pcmCb = cb),
    stop: vi.fn(
      stop ?? (async () => pcm16ToWavBlob(Int16Array.from(chunks.flatMap((c) => [...c])))),
    ),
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
        {...props}
        previewFactory={
          ((_chat: string, callbacks: DictationPreviewCallbacks) => {
            previewCallbacks = callbacks;
            return preview;
          }) as never
        }
        recorderFactory={async () => rec as unknown as VoiceRecording}
      />
    </MemoryRouter>,
  );
  return {
    view,
    refuse: (failure: VoiceFailure) =>
      act(() => previewCallbacks.onPreviewError(`${failure.code}: ${failure.message}`, failure)),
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

  const whisper = () =>
    usePreferencesStore.setState({
      preferences: {
        ...usePreferencesStore.getState().preferences!,
        voiceConfig: {
          ...DEFAULT_SHARED_SETTINGS.voiceConfig,
          dictation: { ...DEFAULT_SHARED_SETTINGS.voiceConfig.dictation, computer: 'whisper' },
        },
      },
    });
  const away = () =>
    new ApiError(503, 'host_offline: The host is offline', { error: 'host_offline' });

  it('Retry while the host is still away leaves one wait: its return reads the recording once', async () => {
    whisper();
    const read = vi
      .fn<(clip: Blob) => Promise<{ transcript: string }>>()
      .mockRejectedValueOnce(away())
      .mockRejectedValueOnce(away())
      .mockResolvedValue({ transcript: 'all of it' });
    const d = dictate(async () => 'unused', read);
    await listening(d);
    d.speak(2);
    usePresenceStore.getState().setHostOnline('d1', false);
    watchHostReturns();
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(session()?.phase).toBe('error'));
    act(() => session()!.controls!.retry!());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(session()?.phase).toBe('error'));
    act(() => usePresenceStore.getState().setHostOnline('d1', true));
    await waitFor(() => expect(input().value).toBe('all of it'));
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('a host that came back while the read was on its way is not missed', async () => {
    whisper();
    const read = vi
      .fn<(clip: Blob) => Promise<{ transcript: string }>>()
      .mockRejectedValueOnce(away())
      .mockResolvedValue({ transcript: 'all of it' });
    const d = dictate(async () => 'unused', read);
    await listening(d);
    d.speak(2);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe('all of it'));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a read whose host is away waits, says no raw code, and reads again by itself when a host returns', async () => {
    whisper();
    const read = vi
      .fn<(clip: Blob) => Promise<{ transcript: string }>>()
      .mockRejectedValueOnce(away())
      .mockResolvedValue({ transcript: 'all of it' });
    const d = dictate(async () => 'unused', read);
    await listening(d);
    d.speak(2);
    usePresenceStore.getState().setHostOnline('d1', false);
    watchHostReturns();
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(session()?.phase).toBe('error'));
    expect(session()?.error).toBe('Waiting for a host to read it');
    expect(await kept()).toHaveLength(1);
    act(() => usePresenceStore.getState().setHostOnline('d1', true));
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

  describe('the audio goes only when its words landed, the person discards it, or it held no speech', () => {
    const endings: Array<[string, Parameters<typeof dictate>[0], Parameters<typeof dictate>[2]]> = [
      [
        'the live stream fails at the stop',
        async () => Promise.reject(new Error('stream lost')),
        undefined,
      ],
      ['the host refused the session', async () => Promise.reject(new Error('refused')), undefined],
      [
        'the recorder throws on stop',
        async () => 'unused',
        async () => Promise.reject(new Error('no clip')),
      ],
      [
        'the clip cannot be converted',
        async () => Promise.reject(new Error('stream lost')),
        async () => new Blob(['not a wav']),
      ],
    ];
    for (const [name, finish, stop] of endings) {
      it(`${name}: what the device holds is read, and the audio stays until those words land`, async () => {
        let answer!: (r: { transcript: string }) => void;
        const read = vi.fn(
          (_clip: Blob) => new Promise<{ transcript: string }>((r) => (answer = r)),
        );
        // A recording read by the next page goes through the same route as this one's own read.
        vi.spyOn(api, 'voiceTranscribe').mockImplementation(((a: { source: Blob }) =>
          read(a.source).then((r) => ({ ok: true, ...r }))) as never);
        const d = dictate(finish, read, stop);
        await listening(d);
        d.speak(3);
        await waitFor(async () => expect(await kept()).toHaveLength(1));
        fireEvent.mouseDown(d.mic);
        await waitFor(() => expect(read).toHaveBeenCalled());
        expect(await kept()).toHaveLength(1);
        await act(async () => answer({ transcript: 'all three seconds' }));
        await waitFor(() => expect(input().value).toBe('all three seconds'));
        await waitFor(async () => expect(await kept()).toEqual([]));
      });
    }

    it('a read that fails keeps it with Try again and Discard, and leaves its audio alone', async () => {
      const read = vi
        .fn<(clip: Blob) => Promise<{ transcript: string }>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue({ transcript: 'later' });
      const d = dictate(async () => Promise.reject(new Error('stream lost')), read);
      await listening(d);
      d.speak(3);
      fireEvent.mouseDown(d.mic);
      await waitFor(() => expect(session()?.error).toBe('Not read: offline'));
      expect(await kept()).toHaveLength(1);
      act(() => session()!.controls.retry!());
      await waitFor(() => expect(input().value).toBe('later'));
      await waitFor(async () => expect(await kept()).toEqual([]));
    });

    it('a read that holds no speech is said, and then the audio goes', async () => {
      const d = dictate(async () => '', undefined);
      await listening(d);
      d.speak(2);
      fireEvent.mouseDown(d.mic);
      await waitFor(() =>
        expect(useUiStore.getState().errors.some((e) => e.message === 'Nothing heard')).toBe(true),
      );
      await waitFor(async () => expect(await kept()).toEqual([]));
    });

    it('words the draft did not take are not marked landed and their audio is kept', async () => {
      const setDraft = vi
        .spyOn(useComposerDraftStore.getState(), 'setDraft')
        .mockImplementation(() => {});
      const d = dictate(
        async () => 'heard live',
        async () => ({ transcript: 'heard live' }),
      );
      await listening(d);
      d.speak(2);
      fireEvent.mouseDown(d.mic);
      await waitFor(() =>
        expect(session()?.error).toBe('Not read: the words could not be saved to the draft'),
      );
      const [meta] = await kept();
      expect(meta).toMatchObject({ landed: false });
      setDraft.mockRestore();
      act(() => session()!.controls.retry!());
      // Words put in twice are the better failure: the person can see them and delete one.
      await waitFor(async () => expect(await kept()).toEqual([]));
      expect(input().value).toContain('heard live');
    });
  });

  it('a host that refuses the live session over its setup: its reason is shown once, and the recording is read at the stop', async () => {
    const read = vi.fn(async () => ({ transcript: 'read at the stop' }));
    const d = dictate(async () => Promise.reject(new Error('refused')), read);
    await listening(d);
    d.speak(2);
    d.refuse({
      code: 'whisper_unavailable',
      message: 'this host has no streaming speech model. Switch Dictation to another engine.',
    });
    expect(screen.getByTestId('dictation-notice').textContent).toBe(
      'Live words off: this host has no streaming speech model. Switch Dictation to another engine. All of it is kept and read when you stop.',
    );
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe('read at the stop'));
  });

  it('a browser with no room refuses the start and says so, and keeps nothing', async () => {
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { estimate: async () => ({ quota: 100 * 1024 * 1024, usage: 90 * 1024 * 1024 }) },
    });
    try {
      useUiStore.setState({ errors: [] });
      const d = dictate(async () => 'unused');
      fireEvent.mouseDown(d.mic);
      fireEvent.mouseUp(d.mic);
      await waitFor(() =>
        expect(
          useUiStore.getState().errors.some((e) => /No space to record/.test(e.detail ?? '')),
        ).toBe(true),
      );
      expect(session()).toBeNull();
      expect(await kept()).toEqual([]);
    } finally {
      Reflect.deleteProperty(navigator, 'storage');
    }
  });

  it('a Send pressed is kept with the recording, so a set-aside or a kill still sends it', async () => {
    vi.spyOn(api, 'voiceTranscribe').mockImplementation((() => new Promise(() => {})) as never);
    const d = dictate(async () => Promise.reject(new Error('no link')));
    await listening(d);
    d.speak(2);
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    fireEvent.click(screen.getByTestId('send-btn'));
    await waitFor(async () => expect((await kept())[0]?.sendAfter).toBe(true));
  });

  describe('with no connection', () => {
    beforeEach(() => {
      usePresenceStore.getState().setConnection('offline');
      usePresenceStore.getState().setHostOnline('d1', false);
    });

    it('the mic starts and stops, the audio is kept, and it is read when the link is back, every word once', async () => {
      let answer!: (r: { transcript: string }) => void;
      const read = vi.fn((_clip: Blob) => new Promise<{ transcript: string }>((r) => (answer = r)));
      vi.spyOn(api, 'voiceTranscribe').mockImplementation(((a: { source: Blob }) =>
        read(a.source).then((r) => ({ ok: true, ...r }))) as never);
      // A new-chat draft whose chat cannot be made without the host: there are no live words.
      const resolveChatId = vi.fn(() => new Promise<string | null>(() => {}));
      const d = dictate(async () => Promise.reject(new Error('no link')), read, undefined, {
        resolveChatId,
      });
      expect(d.mic).not.toBeDisabled();
      await listening(d);
      d.speak(3);
      await waitFor(async () => expect(await kept()).toHaveLength(1));
      fireEvent.mouseDown(d.mic);
      await waitFor(() => expect(read).toHaveBeenCalled());
      expect(await kept()).toHaveLength(1);
      await act(async () => answer({ transcript: 'said with no link' }));
      await waitFor(() => expect(input().value).toBe('said with no link'));
      await waitFor(async () => expect(await kept()).toEqual([]));
    });

    it('a new-chat draft that cannot be made is still a target: the recording is not cancelled', async () => {
      const resolveChatId = vi.fn(async () => null);
      const d = dictate(
        async () => 'unused',
        async () => ({ transcript: 'kept anyway' }),
        undefined,
        {
          resolveChatId,
        },
      );
      await listening(d);
      d.speak(2);
      await waitFor(async () => expect(await kept()).toHaveLength(1));
      expect(session()?.phase).toBe('listening');
    });
  });

  it('a recording waiting on the device is taken up when the dictation that held the microphone ends', async () => {
    const waiting = startRecordingLog(
      recordings.store,
      {
        id: 'old',
        accountId: 'test-account',
        startedAt: 1,
        target: { kind: 'composer', id: 'c2', label: 'Other' },
        sendAfter: false,
        landed: false,
      },
      (e) => {
        throw e;
      },
    );
    vi.spyOn(api, 'voiceTranscribe').mockResolvedValue({
      ok: true,
      transcript: 'from the old one',
    } as never);
    waiting.write(new Int16Array(16000).fill(9));
    await waiting.end();
    const d = dictate(async () => 'new words');
    await listening(d);
    await resumeRecordings();
    expect(await kept()).toHaveLength(2);
    d.speak(2);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe('new words'));
    await waitFor(() =>
      expect(useComposerDraftStore.getState().get('c2')).toBe('from the old one'),
    );
  });

  describe('a recording waiting for the link is set aside by a new dictation', () => {
    const waitingRecording = async () => {
      const log = startRecordingLog(
        recordings.store,
        {
          id: 'old',
          accountId: 'test-account',
          startedAt: 1,
          target: { kind: 'composer', id: 'c2', label: 'Other' },
          sendAfter: false,
          landed: false,
        },
        (e) => {
          throw e;
        },
      );
      log.write(new Int16Array(16000).fill(9));
      await log.end();
    };

    it('one taken up at open: the new dictation starts, and the waiting one is read in order when it ends', async () => {
      useUiStore.setState({ errors: [] });
      await waitingRecording();
      const reads: Array<(r: { ok: true; transcript: string }) => void> = [];
      const voiceTranscribe = vi
        .spyOn(api, 'voiceTranscribe')
        .mockImplementation((() => new Promise((r) => reads.push(r as never))) as never);
      void resumeRecordings();
      await waitFor(() => expect(session()?.phase).toBe('transcribing'));
      const d = dictate(async () => 'new words');
      fireEvent.mouseDown(d.mic);
      fireEvent.mouseUp(d.mic);
      await waitFor(() => expect(session()?.target.id).toBe('c1'));
      await waitFor(() => expect(session()?.phase).toBe('listening'));
      expect(useUiStore.getState().errors).toHaveLength(0);
      // The first read answers after it was set aside: it lands nowhere.
      await act(async () => reads[0]!({ ok: true, transcript: 'too late' }));
      expect(useComposerDraftStore.getState().get('c2')).toBe('');
      expect(await kept()).toHaveLength(2);
      d.speak(2);
      fireEvent.mouseDown(d.mic);
      await waitFor(() => expect(input().value).toBe('new words'));
      await waitFor(() => expect(voiceTranscribe).toHaveBeenCalledTimes(2));
      await act(async () => reads[1]!({ ok: true, transcript: 'from the old one' }));
      await waitFor(() =>
        expect(useComposerDraftStore.getState().get('c2')).toBe('from the old one'),
      );
      await waitFor(async () => expect(await kept()).toEqual([]));
    });

    it('this composer’s own recording whose read is waiting: a second press starts a new dictation', async () => {
      useUiStore.setState({ errors: [] });
      vi.spyOn(api, 'voiceTranscribe').mockImplementation((() => new Promise(() => {})) as never);
      const d = dictate(async () => Promise.reject(new Error('no link')));
      await listening(d);
      d.speak(2);
      fireEvent.mouseDown(d.mic);
      await waitFor(() => expect(session()?.phase).toBe('transcribing'));
      act(() => usePresenceStore.getState().setConnection('offline'));
      fireEvent.mouseUp(d.mic);
      fireEvent.mouseDown(d.mic);
      fireEvent.mouseUp(d.mic);
      await waitFor(() => expect(session()?.phase).toBe('listening'));
      expect(useUiStore.getState().errors).toHaveLength(0);
      expect(await kept()).toHaveLength(2);
    });
  });
});
