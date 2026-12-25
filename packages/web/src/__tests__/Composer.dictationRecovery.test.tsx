// Nothing said is lost on a bad connection (spec/07 § Dictation engines). The live leg is the real
// preview over a fake audio session; the audio is marker audio (word k is 0.4 s of samples equal to
// k + 1), so what the transcribe route was given, and how many seconds of it, can be read back.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { usePreferencesStore, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { Composer } from '../components/Composer.js';
import { api } from '../api/rest.js';
import { composerMicFor } from '../lib/composerMic.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { startDictationPreview } from '../lib/dictationPreview.js';
import { pcm16ToWavBlob, wavBlobToPcm16 } from '../lib/pcmWav.js';
import type { AudioSession, AudioSessionCallbacks } from '../lib/audioSession.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import { reportAccount, clearSharedAccounts } from './presenceHelpers.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

const WORD = 6400;
const words = (n: number): string => Array.from({ length: n }, (_, k) => `w${k + 1}`).join(' ');

function setup(host: 'whole' | 'slow-error') {
  const heard: Int16Array[] = [];
  let open = true;
  let cbs: AudioSessionCallbacks | null = null;
  let fed = 0;
  const chunks: Int16Array[] = [];
  let pcmCb: ((pcm: Int16Array) => void) | null = null;
  const session: AudioSession = {
    sessionId: 's',
    chatId: 'c1',
    setMuted: () => {},
    isMuted: () => false,
    send: () => true,
    setSessionMode: () => {},
    speak: () => {},
    end: () => {},
    sendPcm: (pcm) => {
      if (!open) throw new Error('the audio session is not open');
      heard.push(pcm);
    },
    finishDictation: () => {
      if (host === 'whole') cbs!.onTranscriptFinal(words(Math.ceil(fed / WORD)), true);
      else
        cbs!.onHostError({
          code: 'deepgram_unavailable',
          message: 'did not cover everything',
        } as never);
    },
  };
  const rec = {
    onLevel: () => {},
    onPcm: (cb: (pcm: Int16Array) => void) => {
      pcmCb = cb;
    },
    stop: vi.fn(async () => pcm16ToWavBlob(Int16Array.from(chunks.flatMap((c) => [...c])))),
    cancel: vi.fn(),
  };
  return {
    rec,
    previewFactory: ((chatId, callbacks) =>
      startDictationPreview(chatId, callbacks, async (o) => {
        cbs = o.callbacks;
        return session;
      })) as typeof startDictationPreview,
    speak(seconds: number): void {
      for (let i = 0; i < (seconds * 16000) / 640; i++) {
        const pcm = new Int16Array(640);
        for (let j = 0; j < 640; j++) pcm[j] = Math.floor((fed + j) / WORD) + 1;
        fed += 640;
        chunks.push(pcm);
        act(() => pcmCb?.(pcm));
      }
    },
    drop(): void {
      open = false;
      act(() => cbs!.onClose());
    },
    error(): void {
      act(() => cbs!.onError('socket error'));
    },
  };
}

let readSeconds = 0;
let reads = 0;
const session = () => useDictationSessionStore.getState().session;
const input = () => screen.getByTestId('composer-input') as HTMLTextAreaElement;

beforeEach(() => {
  clearSharedAccounts();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
  reportAccount('d1', true);
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useComposerDraftStore.getState()._reset();
  useUiStore.setState({ errors: [] });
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
  readSeconds = 0;
  reads = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(api, 'voiceTranscribe').mockImplementation((async (a: { source: Blob }) => {
    const pcm = await wavBlobToPcm16(a.source);
    reads++;
    readSeconds += pcm.length / 16000;
    const out: string[] = [];
    for (let i = 0; i < pcm.length; i += WORD) out.push(`w${pcm[i]}`);
    return { ok: true, transcript: out.join(' ') };
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function dictate(host: 'whole' | 'slow-error') {
  const h = setup(host);
  const onSend = vi.fn();
  render(
    <MemoryRouter>
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={onSend}
        previewFactory={h.previewFactory}
        recorderFactory={async () => h.rec as unknown as VoiceRecording}
      />
    </MemoryRouter>,
  );
  const mic = screen.getByTestId('voice-note-btn');
  fireEvent.mouseDown(mic);
  fireEvent.mouseUp(mic);
  await waitFor(() => expect(session()?.phase).toBe('listening'));
  await act(async () => {});
  return { ...h, onSend, mic };
}

describe('web dictation survives a bad connection', () => {
  it('the incident: 90 s, the link drops at 35 s — every word lands once, in order', async () => {
    const d = await dictate('whole');
    d.speak(35);
    d.drop();
    d.speak(55);
    expect(screen.getByTestId('dictation-notice')).toBeTruthy();
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe(words(225)));
    expect(reads).toBe(1);
    expect(readSeconds).toBe(90);
  });

  it('several drops are said once and the recording is read once', async () => {
    const d = await dictate('whole');
    d.speak(20);
    d.drop();
    d.error();
    d.speak(30);
    d.drop();
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe(words(125)));
    expect(reads).toBe(1);
  });

  it('Send pressed during the drop sends the whole recording, once', async () => {
    const d = await dictate('whole');
    d.speak(40);
    d.drop();
    fireEvent.click(screen.getByTestId('send-btn'));
    await waitFor(() => expect(d.onSend).toHaveBeenCalledTimes(1));
    expect(d.onSend.mock.calls[0]![0]).toBe(words(100));
    expect(readSeconds).toBe(40);
  });

  it('while offline Send waits; when the link returns it sends the whole recording, once', async () => {
    const d = await dictate('whole');
    d.speak(30);
    d.drop();
    let answer!: () => void;
    const offline = new Promise<void>((r) => (answer = r));
    const read = vi.mocked(api.voiceTranscribe);
    const real = read.getMockImplementation()!;
    read.mockImplementationOnce(async (a) => {
      await offline;
      return real(a);
    });
    fireEvent.click(screen.getByTestId('send-btn'));
    await act(async () => {});
    expect(d.onSend).not.toHaveBeenCalled();
    await act(async () => answer());
    await waitFor(() => expect(d.onSend).toHaveBeenCalledTimes(1));
    expect(d.onSend.mock.calls[0]![0]).toBe(words(75));
  });

  it('a read that fails keeps the recording and the pressed Send; a new press sets it aside', async () => {
    const d = await dictate('whole');
    d.speak(30);
    d.drop();
    vi.mocked(api.voiceTranscribe).mockRejectedValueOnce(new Error('server 500'));
    fireEvent.click(screen.getByTestId('send-btn'));
    await waitFor(() => expect(session()?.phase).toBe('error'));
    expect(d.onSend).not.toHaveBeenCalled();
    // A new press sets the kept recording aside: its audio stays on the device and a new dictation starts.
    const kept = session()!.token;
    act(() => composerMicFor('c1')!.down(Date.now()));
    await waitFor(() => expect(session()?.token).not.toBe(kept));
    expect(session()?.phase).not.toBe('error');
    expect(
      useUiStore.getState().errors.some((e) => /waiting to be read/.test(e.detail ?? '')),
    ).toBe(false);
  });

  it('a slow provider with no drop: the host says it did not cover everything and the recording is read', async () => {
    const d = await dictate('slow-error');
    d.speak(60);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe(words(150)));
    expect(readSeconds).toBe(60);
  });

  it('a normal dictation is not read twice', async () => {
    const d = await dictate('whole');
    d.speak(60);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe(words(150)));
    expect(reads).toBe(0);
  });
});

/**
 * The same incident with a host that settles words as it hears them (`audio.dictation_confirmed`) and a preview
 * that carries on: each session is a new fake host session that is heard from the sample it was given.
 */
function setupResuming() {
  const sessions: { heard: number; cbs: AudioSessionCallbacks; open: boolean }[] = [];
  const chunks: Int16Array[] = [];
  let pcmCb: ((pcm: Int16Array) => void) | null = null;
  let fed = 0;
  const wordsHeard = (marks: number[]): string => marks.map((m) => `w${m}`).join(' ');
  const rec = {
    onLevel: () => {},
    onPcm: (cb: (pcm: Int16Array) => void) => {
      pcmCb = cb;
    },
    stop: vi.fn(async () => pcm16ToWavBlob(Int16Array.from(chunks.flatMap((c) => [...c])))),
    cancel: vi.fn(),
  };
  return {
    rec,
    sessions,
    previewFactory: ((chatId, callbacks, _open, resume) =>
      startDictationPreview(
        chatId,
        callbacks,
        async (o) => {
          const me = { heard: 0, cbs: o.callbacks, open: true, marks: [] as number[] };
          sessions.push(me);
          return {
            sessionId: 's',
            chatId: 'c1',
            setMuted: () => {},
            isMuted: () => false,
            send: () => true,
            setSessionMode: () => {},
            speak: () => {},
            end: () => {},
            sendPcm: (pcm: Int16Array) => {
              if (!me.open) throw new Error('the audio session is not open');
              for (const v of pcm) {
                if (me.heard % WORD === 0) me.marks.push(v);
                me.heard++;
                if (me.heard % WORD === 0)
                  o.callbacks.onDictationConfirmed?.(me.heard, wordsHeard(me.marks));
              }
            },
            finishDictation: () => o.callbacks.onTranscriptFinal(wordsHeard(me.marks), true),
          } as AudioSession;
        },
        resume,
      )) as typeof startDictationPreview,
    speak(seconds: number): void {
      for (let i = 0; i < (seconds * 16000) / 640; i++) {
        const pcm = new Int16Array(640);
        for (let j = 0; j < 640; j++) pcm[j] = Math.floor((fed + j) / WORD) + 1;
        fed += 640;
        chunks.push(pcm);
        act(() => pcmCb?.(pcm));
      }
    },
    drop(): void {
      const last = sessions.at(-1)!;
      last.open = false;
      act(() => last.cbs.onClose());
    },
  };
}

async function dictateResuming() {
  const h = setupResuming();
  render(
    <MemoryRouter>
      <Composer
        chatId="c1"
        hostId="d1"
        onSend={vi.fn()}
        previewFactory={h.previewFactory}
        recorderFactory={async () => h.rec as unknown as VoiceRecording}
      />
    </MemoryRouter>,
  );
  const mic = screen.getByTestId('voice-note-btn');
  fireEvent.mouseDown(mic);
  fireEvent.mouseUp(mic);
  await waitFor(() => expect(session()?.phase).toBe('listening'));
  await act(async () => {});
  return { ...h, mic };
}

describe('web dictation carries on from where the host stopped', () => {
  const heardSeconds = (h: { sessions: { heard: number }[] }): number =>
    h.sessions.reduce((n, s) => n + s.heard, 0) / 16000;

  it('the incident with the link up: 90 s, a drop at 35 s — a new session is given only what the host had not settled, nothing is read', async () => {
    const d = await dictateResuming();
    d.speak(35);
    d.drop();
    await act(async () => {});
    expect(d.sessions).toHaveLength(2);
    d.speak(55);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe(words(225)));
    expect(reads).toBe(0);
    // 90 s, and the 0.2 s after the last settled word heard again: the unsettled tail only.
    expect(heardSeconds(d)).toBeCloseTo(90.2, 5);
    expect(screen.queryByTestId('dictation-notice')).toBeNull();
  });

  it('with the link down the live words stop, and the stop reads only what the host had not settled', async () => {
    usePresenceStore.getState().setConnection('offline');
    const d = await dictateResuming();
    d.speak(35);
    d.drop();
    expect(screen.getByTestId('dictation-notice')).toBeTruthy();
    d.speak(55);
    fireEvent.mouseDown(d.mic);
    await waitFor(() => expect(input().value).toBe(words(225)));
    expect(reads).toBe(1);
    expect(readSeconds).toBeCloseTo(55.2, 5);
    expect(d.sessions).toHaveLength(1);
  });
});
