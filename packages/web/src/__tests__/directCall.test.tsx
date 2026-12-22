// spec/07 § Direct calls on web and desktop: no voice agent. The device's own
// engines read what the user says, the words go to the chat as voice turns,
// the agent's reply is read aloud here, and the bar says what is happening.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

const sounds = vi.hoisted(() => ({ loops: new Map<string, boolean>(), cues: [] as string[] }));
vi.mock('../lib/callSound.js', () => ({
  playCallSound: (cue: string) => void sounds.cues.push(cue),
  syncCallSoundLoop: (name: string, on: boolean) => void sounds.loops.set(name, on),
}));
import { act, cleanup, render, screen } from '@testing-library/react';
import { useVoiceStore } from '../stores/voiceStore.js';
import {
  type ChatRow,
  type HostPresence,
  useChatStore,
  usePresenceStore,
  usePreferencesStore,
} from '@patch/client';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { NOT_SET_UP } from '@patch/wire/direct-call';
import { useUiStore } from '../stores/uiStore.js';
import { VoiceBar } from '../components/VoiceBar.js';
import { MemoryRouter } from 'react-router-dom';
import { endVoiceCall } from '../lib/voiceController.js';
import { startDirectCall, directLine } from '../lib/direct/directCall.js';
import { deviceSpeechEngines } from '../lib/direct/engines.js';
import { startSpeechEngineReports } from '../lib/direct/engineReport.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { PreparedSpeech } from '@patch/wire/direct-call-runtime';
import type { ProviderKeyId } from '@patch/wire';
import { clearCalls, fakeHost, reviseCall } from './helpers/calls.js';
import { setAccountKeys } from './presenceHelpers.js';

const item = (id: string) => ({ id, label: id });
/** A host holding these keys, with the lists it read from each provider. */
function hostWithKeys(ids: ProviderKeyId[]): HostPresence {
  setAccountKeys(Object.fromEntries(ids.map((id) => [id, true])));
  return {
    hostId: 'h1',
    online: true,
    host: {
      hostName: 'box',
      voiceCatalog: {
        groq: { transcriptionModels: [item('whisper-large-v3-turbo')], at: 1 },
        openai: {
          speechModels: [item('gpt-4o-mini-tts')],
          speechVoices: [item('alloy')],
          at: 1,
        },
      },
    },
  } as unknown as HostPresence;
}

function row(running: boolean): ChatRow {
  return {
    chatId: 'c1',
    chatStatus: { state: running ? 'running' : 'idle', since: 5_000 },
    lastSeq: 0,
  } as unknown as ChatRow;
}

function fakeRecorder() {
  let onPcm: (pcm: Int16Array) => void = () => {};
  const cancel = vi.fn();
  const rec: VoiceRecording = {
    onLevel: () => {},
    onPcm: (cb) => {
      onPcm = cb;
      // A live microphone delivers audio from the start, silence included.
      cb(new Int16Array(320));
    },
    stop: async () => new Blob(),
    cancel,
  };
  const speak = (ms: number, loud: boolean) => {
    for (let t = 0; t < ms; t += 20) {
      const f = new Int16Array(320);
      if (loud) for (let i = 0; i < f.length; i++) f[i] = Math.round(8000 * Math.sin(i / 3));
      onPcm(f);
    }
  };
  return { rec, speak, cancel };
}

/** The account's direct-call setup: the cloud engines its host has keys for. */
const PREFS = {
  ...DEFAULT_SHARED_SETTINGS,
  directCall: {
    stt: { engine: 'groq' as const, model: 'whisper-large-v3-turbo' },
    tts: { engine: 'openai' as const, model: 'gpt-4o-mini-tts', voice: 'alloy' },
  },
};

/** A fake Silero: a window with any sound in it is speech. */
const fakeVad = async () => ({
  label: 'Silero VAD',
  probability: async (w: Int16Array) => (w.some((x) => x !== 0) ? 0.9 : 0.01),
  reset: () => undefined,
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};
/** Ask for the call, and let the host's record bring this device's line up. */
const start = async (...args: Parameters<typeof startDirectCall>): Promise<void> => {
  await startDirectCall(...args);
  await flush();
};

let host: ReturnType<typeof fakeHost>;
beforeEach(() => {
  host = fakeHost();
  clearCalls();
  useVoiceStore.setState({ session: null, note: null });
  usePresenceStore.setState({ hosts: { h1: hostWithKeys(['groq', 'openai']) }, surfaceId: 's1' });
  usePreferencesStore.setState({ preferences: { ...PREFS } });
  useChatStore.setState({ chats: { c1: row(false) }, timelines: { c1: [] } });
});
afterEach(() => {
  endVoiceCall({ silent: true });
  host.mockRestore();
  cleanup();
});

const silentPlayback = { write: () => {}, finish: async () => {}, stop: () => {} };

/** A streamed speak that answers each piece with one audio chunk, telling `seen` what was asked. */
const speakStream = (seen: (path: string, body: object) => void) =>
  async function* (path: string, body: object): AsyncGenerator<unknown> {
    seen(path, body);
    yield { pcmBase64: 'AAAA', sampleRate: 24000 };
    yield { done: true, costUsd: null };
  };

describe('direct call', () => {
  it('a browser with no keys has No speech engine and nothing starts', async () => {
    usePresenceStore.setState({ hosts: { h1: hostWithKeys([]) } });
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    await start('c1');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(pushError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Can’t call direct' }), {
      detail: 'No speech engine',
    });
    expect(sounds.cues).toEqual(['failed']);
  });

  it('nothing picked yet is an error that stays, with a Voice settings action, and starts nothing', async () => {
    usePreferencesStore.setState({ preferences: { ...DEFAULT_SHARED_SETTINGS } });
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    await start('c1');
    expect(useVoiceStore.getState().call).toBeNull();
    expect(pushError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Can’t call direct' }), {
      detail: NOT_SET_UP,
      action: expect.objectContaining({ label: 'Voice settings' }),
    });
    expect(useUiStore.getState().errors.at(-1)).toMatchObject({
      level: 'error',
      detail: NOT_SET_UP,
    });
    // Nothing navigates by itself: that would clear the message with the route change.
    expect(focusedRef(useLayoutStore.getState())).toMatchObject({ kind: 'newChat' });
    pushError.mock.calls[0]![1]!.action!.run();
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'settings', page: 'voice' });
  });

  it('reads the reply a sentence at a time as it streams in, and never a tool call', async () => {
    const mic = fakeRecorder();
    const spoken: string[] = [];
    const post = vi.fn(async () => ({ ok: true })) as never;
    await start('c1', {
      recorder: async () => mic.rec,
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post,
      stream: speakStream((_, body) => spoken.push((body as { text: string }).text)),
      player: () => ({
        prepare: (): PreparedSpeech => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    const first = 'The build is green and every check has passed.';
    const entry = (content: string, streaming: boolean) => ({
      seq: 9,
      at: 1,
      kind: 'message' as const,
      role: 'assistant' as const,
      content,
      streaming,
    });
    const tool = { seq: 8, at: 1, kind: 'tool_call' as const, content: 'Bash: ls' };
    act(() => useChatStore.setState({ timelines: { c1: [tool, entry('The build is gr', true)] } }));
    await flush();
    expect(spoken).toEqual([]);
    act(() =>
      useChatStore.setState({
        timelines: { c1: [tool, entry(`${first} The deploy is sl`, true)] },
      }),
    );
    await flush();
    expect(spoken).toEqual([first]);
    act(() =>
      useChatStore.setState({
        timelines: { c1: [tool, entry(`${first} The deploy is slow though.`, false)] },
      }),
    );
    await flush();
    expect(spoken).toEqual([first, 'The deploy is slow though.']);
    endVoiceCall({ silent: true });
  });

  it('reads speech with the cloud engine, sends it as a voice turn, and reads the reply aloud', async () => {
    const mic = fakeRecorder();
    const posts: [string, Record<string, unknown>][] = [];
    const played: string[] = [];
    const post = vi.fn(async (path: string, body: object) => {
      posts.push([path, body as Record<string, unknown>]);
      if (path.endsWith('/transcribe')) return { transcript: 'what is the status' };
      return { ok: true };
    }) as never;
    await start('c1', {
      recorder: async () => mic.rec,
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post,
      stream: speakStream((path, body) => posts.push([path, body as Record<string, unknown>])),
      player: () => ({
        prepare: (): PreparedSpeech => ({
          play: async () => void played.push('piece'),
          stop: () => {},
        }),
        open: () => ({
          write: () => {},
          finish: async () => void played.push('piece'),
          stop: () => {},
        }),
        close: () => {},
      }),
    });
    // spec/07 § Call lines — the chat's host is told the call opened, once.
    expect(posts.filter(([p]) => p.endsWith('/start'))).toEqual([
      ['/api/voice/direct/start', { chatId: 'c1', callId: expect.any(String) }],
    ]);
    render(
      <MemoryRouter>
        <VoiceBar />
      </MemoryRouter>,
    );
    // The line is up once the microphone is: connected plays, connecting stops.
    await vi.waitFor(() => expect(sounds.cues).toContain('connected'));
    expect(sounds.loops.get('connecting')).toBe(false);
    expect(screen.getByTestId('voice-bar-detail')).toHaveTextContent(
      'HearingGroq WhisperVoiceOpenAIModeDirect call',
    );

    mic.speak(200, false);
    mic.speak(1500, true);
    mic.speak(800, false);
    await flush();
    expect(posts.find(([p]) => p.endsWith('/transcribe'))?.[1]).toMatchObject({
      chatId: 'c1',
      engine: 'groq',
    });
    expect(posts.find(([p]) => p.endsWith('/turn'))?.[1]).toEqual({
      chatId: 'c1',
      text: 'what is the status',
    });

    // The agent works: the bar counts it.
    act(() => useChatStore.setState({ chats: { c1: row(true) } }));
    expect(useVoiceStore.getState().call?.direct?.status.workingSince).toBe(5_000);
    expect(screen.getByLabelText('Thinking…')).toBeTruthy();
    // The call plays the working sound from its own line, whatever the store holds of it.
    expect(sounds.loops.get('agent-working')).toBe(true);

    // Its turn ends with a reply: that is read aloud.
    act(() =>
      useChatStore.setState({
        chats: { c1: row(false) },
        timelines: {
          c1: [{ seq: 7, kind: 'message', role: 'assistant', content: 'All green.' }],
        },
      }),
    );
    await flush();
    expect(sounds.loops.get('agent-working')).toBe(false);
    expect(posts.find(([p]) => p.endsWith('/speak'))?.[1]).toMatchObject({
      engine: 'openai',
      text: 'All green.',
    });
    expect(played).toEqual(['piece']);

    endVoiceCall({ silent: true });
    expect(directLine()).toBeNull();
    expect(mic.cancel).toHaveBeenCalled();
    expect(useVoiceStore.getState().call).toBeNull();
    // spec/07 § Call cost — the host is told the call ended, with what its cloud engines were sent.
    await flush();
    expect(posts.find(([p]) => p.endsWith('/end'))?.[1]).toMatchObject({
      chatId: 'c1',
      usage: {
        stt: {
          engine: 'groq',
          model: 'whisper-large-v3-turbo',
          utteranceSeconds: [expect.any(Number)],
        },
        tts: { engine: 'openai', model: 'gpt-4o-mini-tts', requests: 1, characters: 10 },
      },
    });
  });

  it('a failed engine shows on the bar naming it, and the call stays open', async () => {
    const mic = fakeRecorder();
    await start('c1', {
      recorder: async () => mic.rec,
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post: (async (path: string) => {
        if (path.endsWith('/transcribe')) throw new Error('The account has no Groq key');
        return {};
      }) as never,
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    render(
      <MemoryRouter>
        <VoiceBar />
      </MemoryRouter>,
    );
    mic.speak(200, false);
    mic.speak(1500, true);
    mic.speak(800, false);
    await flush();
    expect(screen.getByTestId('voice-bar-failure')).toHaveTextContent(
      'Groq Whisper — The account has no Groq key',
    );
    expect(directLine()).not.toBeNull();
  });

  it('a Smart Turn model that will not load is named, and nothing is sent', async () => {
    const mic = fakeRecorder();
    const sent: string[] = [];
    usePreferencesStore.setState({
      preferences: { ...PREFS, dictationPauseSeconds: 2 },
    });
    await start('c1', {
      recorder: async () => mic.rec,
      vad: fakeVad,
      turn: async () => {
        throw new Error("the server's Smart Turn model does not match its pinned checksum");
      },
      post: (async (path: string, body: { text?: string }) => {
        if (path.endsWith('/transcribe')) return { transcript: 'hello out there' };
        if (path.endsWith('/turn')) sent.push(body.text ?? '');
        return {};
      }) as never,
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    mic.speak(200, false);
    mic.speak(1500, true);
    mic.speak(800, false);
    await flush();
    expect(useVoiceStore.getState().call?.direct?.status.failure).toMatch(
      /^Smart Turn — .*pinned checksum/,
    );
    mic.speak(5000, false);
    await flush();
    expect(sent).toEqual([]);
  });

  it('the dictation turn-detection setting does not stop a call starting', async () => {
    usePreferencesStore.setState({
      preferences: { ...PREFS, dictationTurnDetection: false },
    });
    await startDirectCall('c1', {
      recorder: async () => fakeRecorder().rec,
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    expect(directLine()).not.toBeNull();
  });
});

describe('direct call speech detection', () => {
  it('a Silero VAD model that will not load is named, and nothing is sent', async () => {
    const mic = fakeRecorder();
    const sent: string[] = [];
    usePreferencesStore.setState({ preferences: { ...PREFS, dictationPauseSeconds: 2 } });
    await start('c1', {
      recorder: async () => mic.rec,
      vad: async () => {
        throw new Error("the server's Silero VAD model does not match its pinned checksum");
      },
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post: (async (path: string, body: { text?: string }) => {
        if (path.endsWith('/transcribe')) return { transcript: 'hello out there' };
        if (path.endsWith('/turn')) sent.push(body.text ?? '');
        return {};
      }) as never,
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    mic.speak(1500, true);
    mic.speak(3000, false);
    await flush();
    expect(useVoiceStore.getState().call?.direct?.status.failure).toMatch(
      /^Silero VAD — .*pinned checksum/,
    );
    expect(sent).toEqual([]);
  });
});

describe('engines on this device', () => {
  it('the desktop reports Parakeet and Kokoro once downloaded; a browser reports none', async () => {
    expect(await deviceSpeechEngines(undefined)).toEqual({ stt: [], tts: [] });
    const bridge = {
      localStt: { status: async () => ({ installed: true }), read: async () => '' },
      localTts: {
        status: async () => ({ installed: true, voices: ['af_heart'], model: 'kokoro-82m-v1.0' }),
      },
    } as never;
    expect(await deviceSpeechEngines(bridge)).toEqual({
      stt: [{ engine: 'parakeet', where: 'device', models: ['parakeet-tdt-0.6b-v3'] }],
      tts: [
        { engine: 'kokoro', where: 'device', models: ['kokoro-82m-v1.0'], voices: ['af_heart'] },
      ],
    });
  });

  it('reports on connect, and again only when the engines change', async () => {
    const sent: unknown[] = [];
    let report = { stt: [], tts: [] } as { stt: unknown[]; tts: unknown[] };
    const r = startSpeechEngineReports(
      (e) => sent.push(e),
      async () => report as never,
    );
    r.report();
    await flush();
    expect(sent).toEqual([{ type: 'surface.speech_engines', stt: [], tts: [] }]);
    usePresenceStore.setState({ hosts: {} });
    await flush();
    expect(sent.length).toBe(1);
    report = { stt: [{ engine: 'groq', where: 'cloud', models: ['m'] }], tts: [] };
    usePresenceStore.setState({ hosts: { h1: hostWithKeys(['groq']) } });
    await flush();
    expect(sent.length).toBe(2);
    r.report();
    await flush();
    expect(sent.length).toBe(3);
    r.stop();
  });
});

describe('pausing a direct call', () => {
  it('switched to another chat, the call carries on there: the words go to it and only its new replies are read', async () => {
    const opened: ReturnType<typeof fakeRecorder>[] = [];
    const posts: [string, Record<string, unknown>][] = [];
    const post = vi.fn(async (path: string, body: object) => {
      posts.push([path, body as Record<string, unknown>]);
      if (path.endsWith('/transcribe')) return { transcript: 'what about the garden' };
      return { ok: true };
    }) as never;
    useChatStore.setState({
      chats: { c1: row(false), c2: { ...row(false), name: '🌱 Garden', lastSeq: 8 } },
      // c2's transcript is not in memory here: it loads after the call has moved to it.
      timelines: { c1: [] },
    });
    await start('c1', {
      recorder: async () => {
        const mic = fakeRecorder();
        opened.push(mic);
        return mic.rec;
      },
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post,
      stream: speakStream((path, body) => posts.push([path, body as Record<string, unknown>])),
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    const held = Object.values(useVoiceStore.getState().calls.calls)[0]!;
    expect(directLine()).toEqual({ callId: held.callId, chatId: 'c1' });
    // The host switched the call (patch_switch_call): its record is on c2 now.
    act(() => void reviseCall(held, { chatId: 'c2' }));
    await flush();
    expect(directLine()).toEqual({ callId: held.callId, chatId: 'c2' });
    expect(opened).toHaveLength(2);
    expect(opened[0]!.cancel).toHaveBeenCalled();
    // The same call: nothing ended, and no second call was asked for.
    expect(posts.filter(([p]) => p.endsWith('/end'))).toEqual([]);
    expect(useVoiceStore.getState().call?.chatId).toBe('c2');
    opened[1]!.speak(200, false);
    opened[1]!.speak(1500, true);
    opened[1]!.speak(800, false);
    await flush();
    expect(posts.find(([p]) => p.endsWith('/turn'))?.[1]).toEqual({
      chatId: 'c2',
      text: 'what about the garden',
    });
    act(() =>
      useChatStore.setState({
        timelines: {
          c1: [{ seq: 3, kind: 'message', role: 'assistant', content: 'Not this one.' }],
          c2: [
            { seq: 5, kind: 'message', role: 'assistant', content: 'Your water bill is due.' },
            { seq: 9, kind: 'message', role: 'assistant', content: 'The roses are fine.' },
          ],
        },
      }),
    );
    await flush();
    const spoken = posts.filter(([p]) => p.endsWith('/speak')).map(([, b]) => b['text']);
    // The call says the switch once in its own voice, then reads the new chat's reply.
    expect(spoken).toEqual(['Switched to Garden', 'The roses are fine.']);
  });

  it('pause closes the line and keeps the call; resume reopens it on the same chat', async () => {
    const { pauseVoiceCall, resumeVoiceCall } = await import('../lib/voiceController.js');
    const opened: ReturnType<typeof fakeRecorder>[] = [];
    await start('c1', {
      recorder: async () => {
        const mic = fakeRecorder();
        opened.push(mic);
        return mic.rec;
      },
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post: (async () => ({})) as never,
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    expect(directLine()).not.toBeNull();
    pauseVoiceCall();
    expect(directLine()).toBeNull();
    expect(opened[0]!.cancel).toHaveBeenCalled();
    expect(useVoiceStore.getState().call?.paused).toBe('button');
    expect(useVoiceStore.getState().call?.direct).not.toBeNull();
    await resumeVoiceCall();
    await flush();
    expect(directLine()).not.toBeNull();
    expect(opened.length).toBe(2);
    expect(useVoiceStore.getState().call?.paused).toBeNull();
  });
});

describe('direct call on Deepgram Flux', () => {
  const FLUX_PREFS = {
    ...DEFAULT_SHARED_SETTINGS,
    directCall: {
      stt: { engine: 'deepgram-flux' as const, model: 'flux-general-en' },
      tts: { engine: 'openai' as const, model: 'gpt-4o-mini-tts', voice: 'alloy' },
    },
    directCallFluxEotThreshold: 0.8,
    directCallFluxEotTimeoutMs: 7000,
  };

  /** Flux's stream as the host relays it: the session, ready, and then whatever the test pushes. */
  function fluxServer() {
    const opened: Array<{ body: Record<string, unknown>; signal: AbortSignal }> = [];
    let push: (l: unknown) => void = () => {};
    const stream = async function* (
      path: string,
      body: object,
      signal: AbortSignal,
    ): AsyncGenerator<unknown> {
      if (path !== '/api/voice/direct/flux') return;
      opened.push({ body: body as Record<string, unknown>, signal });
      const queue: unknown[] = [{ sessionId: 's1' }, { event: { kind: 'ready' } }];
      let wake: () => void = () => {};
      push = (l) => {
        queue.push(l);
        wake();
      };
      signal.addEventListener('abort', () => wake());
      for (;;) {
        if (queue.length > 0) yield queue.shift();
        else if (signal.aborted) return;
        else await new Promise<void>((r) => (wake = r));
      }
    };
    return { stream, opened, push: (l: unknown) => push(l) };
  }

  it('streams the microphone to Flux with the settings, sends what Flux ends a turn with, and loads no detector', async () => {
    usePresenceStore.setState({ hosts: { h1: hostWithKeys(['deepgram', 'openai']) } });
    usePreferencesStore.setState({ preferences: { ...FLUX_PREFS } });
    const mic = fakeRecorder();
    const flux = fluxServer();
    const posts: [string, Record<string, unknown>][] = [];
    const detector = vi.fn();
    await start('c1', {
      recorder: async () => mic.rec,
      // A Flux call asks neither Silero nor Smart Turn for anything.
      vad: (async () => detector()) as never,
      turn: (async () => detector()) as never,
      post: (async (path: string, body: object) => {
        posts.push([path, body as Record<string, unknown>]);
        return {};
      }) as never,
      stream: flux.stream,
      player: () => ({
        prepare: (): PreparedSpeech => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    render(
      <MemoryRouter>
        <VoiceBar />
      </MemoryRouter>,
    );
    await vi.waitFor(() => expect(sounds.cues).toContain('connected'));
    expect(flux.opened[0]!.body).toEqual({
      chatId: 'c1',
      model: 'flux-general-en',
      eotThreshold: 0.8,
      eotTimeoutMs: 7000,
    });
    expect(screen.getByTestId('voice-bar-detail')).toHaveTextContent('HearingDeepgram Flux');
    mic.speak(400, true);
    await flush();
    const audio = posts.filter(([p]) => p === '/api/voice/direct/flux/audio');
    expect(audio.length).toBeGreaterThan(0);
    expect(audio[0]![1]).toMatchObject({ chatId: 'c1', sessionId: 's1', seq: 0 });
    flux.push({ event: { kind: 'start', turnIndex: 0, transcript: '', windowEnd: 0.1 } });
    await flush();
    expect(useVoiceStore.getState().call?.direct?.status?.line).toBe('hearing');
    flux.push({
      event: {
        kind: 'end',
        turnIndex: 0,
        transcript: 'what is the status',
        windowEnd: 1.5,
        lastWordEnd: 1.1,
        confidence: 0.9,
        trigger: 'model',
      },
    });
    await flush();
    expect(posts).toContainEqual([
      '/api/voice/direct/turn',
      { chatId: 'c1', text: 'what is the status' },
    ]);
    expect(detector).not.toHaveBeenCalled();
    endVoiceCall({ silent: true });
  });

  it('a refusal shows on the call bar naming Flux, with no other engine standing in', async () => {
    usePresenceStore.setState({ hosts: { h1: hostWithKeys(['deepgram', 'openai']) } });
    usePreferencesStore.setState({ preferences: { ...FLUX_PREFS } });
    const mic = fakeRecorder();
    const posts: string[] = [];
    await start('c1', {
      recorder: async () => mic.rec,
      post: (async (path: string) => {
        posts.push(path);
        return {};
      }) as never,
      stream: async function* (path: string) {
        if (path === '/api/voice/direct/flux') {
          yield { sessionId: 's1' };
          yield { error: { message: 'out of credit', retryable: false } };
        }
      },
      player: () => ({
        prepare: (): PreparedSpeech => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    mic.speak(200, true);
    await flush();
    expect(useVoiceStore.getState().call?.direct?.status?.failure).toBe(
      'Deepgram Flux — out of credit',
    );
    expect(posts.some((p) => p.endsWith('/transcribe'))).toBe(false);
    endVoiceCall({ silent: true });
  });

  it('pause closes the stream and releases the microphone; resume opens a new one', async () => {
    const { pauseVoiceCall, resumeVoiceCall } = await import('../lib/voiceController.js');
    usePresenceStore.setState({ hosts: { h1: hostWithKeys(['deepgram', 'openai']) } });
    usePreferencesStore.setState({ preferences: { ...FLUX_PREFS } });
    const flux = fluxServer();
    const opened: ReturnType<typeof fakeRecorder>[] = [];
    await start('c1', {
      recorder: async () => {
        const mic = fakeRecorder();
        opened.push(mic);
        return mic.rec;
      },
      post: (async () => ({})) as never,
      stream: flux.stream,
      player: () => ({
        prepare: () => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    opened[0]!.speak(200, true);
    await flush();
    expect(flux.opened).toHaveLength(1);
    pauseVoiceCall();
    await flush();
    expect(opened[0]!.cancel).toHaveBeenCalled();
    expect(flux.opened[0]!.signal.aborted).toBe(true);
    await resumeVoiceCall();
    await flush();
    opened[1]!.speak(200, true);
    await flush();
    expect(flux.opened).toHaveLength(2);
    expect(flux.opened[1]!.signal.aborted).toBe(false);
    endVoiceCall({ silent: true });
    await flush();
    expect(flux.opened[1]!.signal.aborted).toBe(true);
  });
});

describe('direct call sounds', () => {
  it('rings until the microphone delivers audio, and only then says it connected', async () => {
    sounds.cues.length = 0;
    let deliver: (pcm: Int16Array) => void = () => {};
    const rec: VoiceRecording = {
      onLevel: () => {},
      onPcm: (cb) => {
        deliver = cb;
      },
      stop: async () => new Blob(),
      cancel: vi.fn(),
    };
    const started = startDirectCall('c1', {
      recorder: async () => rec,
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post: vi.fn(async () => ({ ok: true })) as never,
      stream: speakStream(() => {}),
      player: () => ({
        prepare: (): PreparedSpeech => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    await flush();
    // The microphone is open but has delivered nothing: the call is not ready yet.
    expect(sounds.loops.get('connecting')).toBe(true);
    expect(sounds.cues).not.toContain('connected');
    expect(useVoiceStore.getState().call?.phase).toBe('connecting');
    deliver(new Int16Array(320));
    await act(async () => {
      await started;
    });
    expect(sounds.loops.get('connecting')).toBe(false);
    expect(sounds.cues).toEqual(['connected']);
    expect(useVoiceStore.getState().call?.phase).toBe('listening');
  });

  it('says nothing about connecting when the call ended before it was ready', async () => {
    sounds.cues.length = 0;
    await startDirectCall('c1', {
      recorder: async () => silentMic(),
      vad: fakeVad,
      turn: async () => ({ label: 'Smart Turn', probability: async () => 0.9 }),
      post: vi.fn(async () => ({ ok: true })) as never,
      stream: speakStream(() => {}),
      player: () => ({
        prepare: (): PreparedSpeech => ({ play: async () => {}, stop: () => {} }),
        open: () => silentPlayback,
        close: () => {},
      }),
    });
    expect(sounds.loops.get('connecting')).toBe(true);
    endVoiceCall({ silent: true });
    await flush();
    expect(sounds.cues).not.toContain('connected');
    expect(useVoiceStore.getState().call).toBeNull();
  });
});

/** A microphone that opens and never delivers a frame. */
function silentMic(): VoiceRecording {
  return { onLevel: () => {}, onPcm: () => {}, stop: async () => new Blob(), cancel: vi.fn() };
}
