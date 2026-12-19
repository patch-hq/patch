// spec/07 § Direct calls on the phone: Android's own engines (or the account's
// cloud ones through the chat's host) behind the shared runtime; the words go
// to the chat as voice turns and the agent's reply is read aloud on the phone.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { startVoiceAudioService } from '../src/lib/voiceAudioService';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useSettingsStore } from '../src/stores/settingsStore';
import { useUiStore } from '../src/stores/uiStore';
import {
  deviceSpeechEngines,
  directLine,
  buildTextToSpeech,
  startDirectCall,
  type PatchDirectCallModule,
} from '../src/lib/directCall';
import { endVoiceCall, pauseVoiceCall, resumeVoiceCall } from '../src/lib/voiceCall';
import { playCallSound, syncCallSoundLoop } from '../src/lib/callSounds';
import { callCommands } from '../src/lib/callCommands';
import { clearCalls, fakeHost, reviseCall, seedCall } from './testUtils/calls';

/** What the call last asked of the working sound. */
const workingSound = (): unknown =>
  vi
    .mocked(syncCallSoundLoop)
    .mock.calls.filter(([name]) => name === 'agent-working')
    .at(-1)?.[1];

vi.mock('../src/lib/callSounds', () => ({
  playCallSound: vi.fn(async () => {}),
  callSoundsQuiet: vi.fn(async () => {}),
  syncCallSoundLoop: vi.fn(),
}));
vi.mock('../src/lib/voiceAudioService', async () => ({
  ...(await import('./testUtils/callOutputs')).voiceAudioServiceFake,
  stopVoiceAudioService: vi.fn(async () => {}),
  updateVoiceAudioService: vi.fn(async () => {}),
  onVoiceServiceAction: vi.fn(() => () => {}),
}));

function fakeModule(over: Partial<PatchDirectCallModule> = {}) {
  const calls = { transcribe: 0, speak: [] as string[], turn: 0 };
  const mod: PatchDirectCallModule = {
    deviceEngines: async () => ({ stt: true, voices: ['en-gb-x-gba-local'] }),
    transcribe: async () => {
      calls.transcribe++;
      return 'is the build green';
    },
    speak: async (text) => void calls.speak.push(text),
    stopSpeaking: async () => {},
    playPcm: async () => {},
    stopPcm: async () => {},
    loadSmartTurn: async () => {},
    loadSileroVad: async () => {},
    vadReset: async () => {},
    // Silent audio is all zero bytes, which base64 writes as only A and =.
    vadProbability: async (b64: string) => (b64.replace(/[A=]/g, '') === '' ? 0.01 : 0.9),
    turnProbability: async () => {
      calls.turn++;
      return 0.9;
    },
    ...over,
  };
  return { mod, calls };
}

function fakeMic() {
  let frame: (pcm: Int16Array) => void = () => {};
  const mic = {
    start: vi.fn(async (onFrame: (pcm: Int16Array) => void) => {
      frame = onFrame;
    }),
    stop: vi.fn(async () => {}),
  };
  const say = (ms: number, loud: boolean) => {
    for (let t = 0; t < ms; t += 20) {
      const f = new Int16Array(320);
      if (loud) for (let i = 0; i < f.length; i++) f[i] = Math.round(8000 * Math.sin(i / 3));
      frame(f);
    }
  };
  return { mic, say };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

const directCallActive = (): boolean => directLine() !== null;
/** Hang up, and let the host's record take the line down. */
const endDirectCall = async (): Promise<void> => {
  endVoiceCall();
  await flush();
};
/** Ask for the call, and let the host's record bring this phone's line up. */
const start = async (...args: Parameters<typeof startDirectCall>): Promise<void> => {
  await startDirectCall(...args);
  await flush();
};

beforeEach(async () => {
  fakeHost();
  await endDirectCall();
  clearCalls();
  useVoiceStore.setState({ activeSession: null, callDirect: null, callPaused: null });
  usePresenceStore.setState({ hosts: {}, surfaceId: 's-phone' } as never);
  useSettingsStore.setState({
    data: {
      preferences: {
        ...DEFAULT_SHARED_SETTINGS,
        // The account's direct-call setup: each device's own engines.
        directCall: { stt: { engine: 'device' }, tts: { engine: 'device' } },
      },
    },
  } as never);
  useChatStore.setState({
    chats: { c1: { chatId: 'c1', chatStatus: { state: 'idle', since: 0 } } },
    timelines: { c1: [] },
  } as never);
});

describe('the phone’s engines', () => {
  it('reports Android’s recogniser and its installed voices', async () => {
    expect(await deviceSpeechEngines(fakeModule().mod)).toEqual({
      stt: [{ engine: 'android', where: 'device', models: ['on-device'] }],
      tts: [
        {
          engine: 'android',
          where: 'device',
          models: ['android-tts'],
          voices: ['en-gb-x-gba-local'],
        },
      ],
    });
    const none = fakeModule({ deviceEngines: async () => ({ stt: false, voices: [] }) });
    expect(await deviceSpeechEngines(none.mod)).toEqual({ stt: [], tts: [] });
  });
});

describe('a direct call on the phone', () => {
  it('hears, sends a voice turn, and reads the agent’s reply with Android’s voice', async () => {
    const { mod, calls } = fakeModule();
    const { mic, say } = fakeMic();
    const posts: [string, object][] = [];
    await start('c1', {
      mod,
      mic,
      post: (async (path: string, body: object) => {
        posts.push([path, body]);
        return {};
      }) as never,
    });
    expect(useVoiceStore.getState().callDirect?.engines).toEqual({
      hearing: 'Android',
      voice: 'Android',
    });
    expect(directCallActive()).toBe(true);
    expect(startVoiceAudioService).toHaveBeenCalledWith('c1', expect.anything());
    say(200, false);
    say(1500, true);
    say(800, false);
    await flush();
    expect(calls.turn).toBeGreaterThan(0);
    expect(posts).toContainEqual([
      '/api/voice/direct/turn',
      { chatId: 'c1', text: 'is the build green' },
    ]);
    // spec/07 § Call lines — the chat's host is told the call opened, once.
    expect(posts.filter(([p]) => p === '/api/voice/direct/start')).toEqual([
      ['/api/voice/direct/start', { chatId: 'c1', callId: expect.any(String) }],
    ]);
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', chatStatus: { state: 'running', since: 5 } } },
    } as never);
    expect(useVoiceStore.getState().callDirect?.status.workingSince).toBe(5);
    // The working sound comes from the call's own line: it plays, and it does not
    // depend on the store's copy of the call, which a record can reset.
    expect(workingSound()).toBe(true);
    useVoiceStore.setState({ callDirect: null });
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', chatStatus: { state: 'idle', since: 9 } } },
      timelines: {
        c1: [{ seq: 3, at: 1, kind: 'message', role: 'assistant', content: 'Yes, green.' }],
      },
    } as never);
    await flush();
    expect(workingSound()).toBe(false);
    expect(calls.speak).toEqual(['Yes, green.']);
    // spec/07 § A call can move between devices — the host is told where reading would carry on.
    expect(posts).toContainEqual([
      '/api/voice/direct/reading',
      { chatId: 'c1', callId: expect.any(String), seq: 3, offset: 0 },
    ]);
    // spec/07 § Call cost — hanging up tells the host, which leaves the call's line.
    // The phone's own engines sent nothing to a cloud engine, so nothing is counted.
    await endDirectCall();
    expect(posts).toContainEqual([
      '/api/voice/direct/end',
      {
        chatId: 'c1',
        callId: expect.any(String),
        startedAt: expect.any(Number),
        usage: {
          stt: { engine: 'android', model: expect.any(String), utteranceSeconds: [] },
          tts: { engine: 'android', model: 'android-tts', requests: 0, characters: 0 },
        },
      },
    ]);
  });

  it('a Silero VAD model that will not load is named and said, and nothing is sent', async () => {
    const { mod, calls } = fakeModule({
      loadSileroVad: async () => {
        throw new Error("the server's Silero VAD model does not match its pinned checksum");
      },
    });
    const { mic, say } = fakeMic();
    const posts: string[] = [];
    await start('c1', {
      mod,
      mic,
      post: (async (path: string) => {
        posts.push(path);
        return {};
      }) as never,
    });
    say(1500, true);
    say(3500, false);
    await flush();
    expect(useVoiceStore.getState().callDirect?.status.failure).toMatch(
      /^Silero VAD — .*pinned checksum/,
    );
    expect(playCallSound).toHaveBeenCalledWith('failed');
    expect(calls.speak).toEqual([
      "Silero VAD: the server's Silero VAD model does not match its pinned checksum.",
    ]);
    expect(posts.some((p) => p.endsWith('/turn'))).toBe(false);
  });

  it('reads the reply a sentence at a time as its text streams in', async () => {
    const { mod, calls } = fakeModule();
    const { mic } = fakeMic();
    await start('c1', {
      mod,
      mic,
      post: (async () => ({})) as never,
    });
    const first = 'The build is green and every check has passed.';
    const delta = (d: string) =>
      useChatStore
        .getState()
        .applyEvent({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 4, delta: d } as never);
    delta('The build is gr');
    delta('een and every check has passed. The deploy is sl');
    await flush();
    expect(calls.speak).toEqual([first]);
    expect(useChatStore.getState().timelines['c1']).toHaveLength(1);
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'assistant',
      content: `${first} The deploy is slow though.`,
    } as never);
    await flush();
    expect(calls.speak).toEqual([first, 'The deploy is slow though.']);
    // The finished message replaced the streamed one in place.
    expect(useChatStore.getState().timelines['c1']).toEqual([
      expect.objectContaining({ seq: 4, content: expect.stringContaining('deploy is slow') }),
    ]);
    await endDirectCall();
  });
});

describe('a call switched to another chat', () => {
  it('says the switch aloud once in the call’s voice, once the new chat’s line is up', async () => {
    const { mod, calls } = fakeModule();
    const { mic } = fakeMic();
    useChatStore.setState({
      chats: {
        c1: { chatId: 'c1', chatStatus: { state: 'idle', since: 0 } },
        c2: {
          chatId: 'c2',
          name: '🌱 Garden',
          folder: '/x',
          chatStatus: { state: 'idle', since: 0 },
        },
      },
      timelines: { c1: [], c2: [] },
    } as never);
    await start('c1', { mod, mic, post: (async () => ({})) as never });
    expect(calls.speak).toEqual([]);
    const held = Object.values(useVoiceStore.getState().calls.calls)[0]!;
    reviseCall(held, { chatId: 'c2' });
    await flush();
    expect(mic.start).toHaveBeenCalledTimes(2);
    expect(calls.speak).toEqual(['Switched to Garden']);
    await endDirectCall();
  });
});

describe('direct call refusals and pause', () => {
  it('no microphone permission ends the call before the call service starts', async () => {
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    vi.mocked(startVoiceAudioService).mockClear();
    const { mic } = fakeMic();
    await start('c1', { mod: fakeModule().mod, mic, micPermission: async () => false });
    // The service is a microphone foreground service: starting it without the
    // permission makes Android kill the app.
    expect(startVoiceAudioService).not.toHaveBeenCalled();
    expect(mic.start).not.toHaveBeenCalled();
    // Ending goes through the host's record, which lands a few ticks later.
    await vi.waitFor(() => expect(useVoiceStore.getState().activeSession).toBeNull());
    expect(pushError).toHaveBeenCalledWith(expect.anything(), {
      detail: 'Patch has no permission to use the microphone.',
    });
    // The reason outlives the call, so the call screen can still show it.
    expect(useVoiceStore.getState().callProblem).toEqual({
      chatId: 'c1',
      detail: 'Patch has no permission to use the microphone.',
    });
  });

  it('a phone with no engine and no keys has No speech engine', async () => {
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    const { mod } = fakeModule({ deviceEngines: async () => ({ stt: false, voices: [] }) });
    await start('c1', { mod, mic: fakeMic().mic });
    expect(useVoiceStore.getState().activeSession).toBeNull();
    expect(pushError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Can’t call direct' }), {
      detail: 'No speech engine',
    });
    expect(playCallSound).toHaveBeenCalledWith('failed');
  });

  it('nothing picked yet opens Settings → Voice calls rather than failing', async () => {
    useSettingsStore.setState({
      data: { preferences: { ...DEFAULT_SHARED_SETTINGS } },
    } as never);
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    const pushInvitation = vi.spyOn(useUiStore.getState(), 'pushInvitation');
    const openSetup = vi.fn();
    await start('c1', { mod: fakeModule().mod, mic: fakeMic().mic, openSetup });
    expect(useVoiceStore.getState().activeSession).toBeNull();
    expect(pushError).not.toHaveBeenCalled();
    // The reason is said, with the way to the setting as an action; nothing opens by itself.
    expect(pushInvitation).toHaveBeenCalledWith(
      'Can’t call direct',
      expect.objectContaining({ label: 'Voice settings' }),
      expect.any(String),
    );
    expect(openSetup).not.toHaveBeenCalled();
    pushInvitation.mock.calls[0]![1]!.run();
    expect(openSetup).toHaveBeenCalledOnce();
  });

  it('On device calls on Android’s own speech', async () => {
    useSettingsStore.setState({
      data: {
        preferences: {
          ...DEFAULT_SHARED_SETTINGS,
          directCall: { stt: { engine: 'device' }, tts: { engine: 'device' } },
        },
      },
    } as never);
    await start('c1', {
      mod: fakeModule().mod,
      mic: fakeMic().mic,
      post: (async () => ({})) as never,
    });
    expect(useVoiceStore.getState().callDirect?.engines).toEqual({
      hearing: 'Android',
      voice: 'Android',
    });
  });

  it('pause releases the microphone and keeps the call; resume opens it again', async () => {
    const { mod } = fakeModule();
    const { mic } = fakeMic();
    await start('c1', { mod, mic, post: (async () => ({})) as never });
    pauseVoiceCall();
    await flush();
    expect(directCallActive()).toBe(false);
    expect(mic.stop).toHaveBeenCalled();
    expect(useVoiceStore.getState().callDirect).not.toBeNull();
    resumeVoiceCall();
    await flush();
    expect(directCallActive()).toBe(true);
    expect(mic.start).toHaveBeenCalledTimes(2);
    await endDirectCall();
    expect(useVoiceStore.getState().activeSession).toBeNull();
  });
});

describe('a direct call over a paused call', () => {
  it('replaces the paused call', async () => {
    seedCall('c9', { state: 'paused', pauseReason: 'button' });
    const { mod } = fakeModule();
    await start('c1', {
      mod,
      mic: fakeMic().mic,
      post: (async () => ({})) as never,
    });
    expect(callCommands.request).toHaveBeenCalledWith({ op: 'end', callId: 'call-c9' });
    expect(useVoiceStore.getState().activeSession?.chatId).toBe('c1');
    expect(useVoiceStore.getState().callDirect).not.toBeNull();
    await endDirectCall();
  });
});

describe('a cloud reply streamed to the phone', () => {
  const resolved = {
    tts: { engine: 'openai', model: 'tts-1', voice: 'alloy', sound: {} },
  } as never;
  const stream = (lines: unknown[]) =>
    async function* () {
      yield* lines;
    } as never;
  const pcm = Buffer.from(Int16Array.from([1, 2]).buffer).toString('base64');

  it('plays each chunk through the native stream as it arrives, in order', async () => {
    const native: string[] = [];
    const { mod } = fakeModule({
      openPcmStream: async (rate) => void native.push(`open ${rate}`),
      appendPcm: (b64) => void native.push(`append ${b64}`),
      finishPcmStream: async () => void native.push('finish'),
      stopPcm: async () => void native.push('stop'),
    });
    const { newDirectCallMeter } = await import('@patch/wire/direct-call-runtime');
    const tts = buildTextToSpeech(resolved, {
      chatId: 'c1',
      post: (async () => ({})) as never,
      stream: stream([
        { pcmBase64: pcm, sampleRate: 24000 },
        { pcmBase64: pcm, sampleRate: 24000 },
        { done: true, costUsd: 0.01 },
      ]),
      mod,
      meter: newDirectCallMeter(),
    });
    const piece = await tts.prepare('Hello.');
    await piece.play();
    expect(native).toEqual(['open 24000', `append ${pcm}`, `append ${pcm}`, 'finish']);
  });

  it('a build whose native module cannot stream plays the whole clip', async () => {
    const played: string[] = [];
    const { mod } = fakeModule({ playPcm: async (_b64, rate) => void played.push(`play ${rate}`) });
    const { newDirectCallMeter } = await import('@patch/wire/direct-call-runtime');
    const bodies: object[] = [];
    const tts = buildTextToSpeech(resolved, {
      chatId: 'c1',
      post: (async (_p: string, body: object) => {
        bodies.push(body);
        return { pcmBase64: pcm, sampleRate: 24000, costUsd: null };
      }) as never,
      stream: stream([]),
      mod,
      meter: newDirectCallMeter(),
    });
    await (await tts.prepare('Hello.')).play();
    expect(played).toEqual(['play 24000']);
    expect(bodies[0]).not.toHaveProperty('stream');
  });
});
