// A call that opens while the agent is mid-reply (spec/07 § Direct calls).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useSettingsStore } from '../src/stores/settingsStore';
import { startDirectCall, type PatchDirectCallModule } from '../src/lib/directCall';
import { endVoiceCall } from '../src/lib/voiceCall';
import { clearCalls, fakeHost } from './testUtils/calls';

vi.mock('../src/lib/callSounds', () => ({
  playCallSound: vi.fn(async () => {}),
  syncCallSoundLoop: vi.fn(),
}));
vi.mock('../src/lib/voiceAudioService', () => ({
  startVoiceAudioService: vi.fn(async () => {}),
  stopVoiceAudioService: vi.fn(async () => {}),
  updateVoiceAudioService: vi.fn(async () => {}),
  onVoiceServiceAction: vi.fn(() => () => {}),
  currentCallRoute: vi.fn(async () => 'earpiece' as const),
  setCallSpeaker: vi.fn(async () => undefined),
}));

const spoken: string[] = [];
const mod: PatchDirectCallModule = {
  deviceEngines: async () => ({ stt: true, voices: ['v'] }),
  transcribe: async () => 'hello',
  speak: async (text) => void spoken.push(text),
  stopSpeaking: async () => {},
  playPcm: async () => {},
  stopPcm: async () => {},
  loadSmartTurn: async () => {},
  loadSileroVad: async () => {},
  vadReset: async () => {},
  // Silent audio is all zero bytes, which base64 writes as only A and =.
  vadProbability: async (b64: string) => (b64.replace(/[A=]/g, '') === '' ? 0.01 : 0.9),
  turnProbability: async () => 0.9,
};
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Hang up, and let the host's record take the line down. */
const endDirectCall = async (): Promise<void> => {
  endVoiceCall();
  await flush();
};
const apply = (e: object) => useChatStore.getState().applyEvent(e as never);
const delta = (seq: number, d: string) =>
  apply({ type: 'chat.message_delta', chatId: 'c1', messageSeq: seq, delta: d });
const final = (seq: number, content: string) =>
  apply({ type: 'chat.message', chatId: 'c1', seq, role: 'assistant', content });

beforeEach(async () => {
  // Android puts a call's audio on the speaker as soon as the call starts.
  useVoiceStore.subscribe((st) => {
    if (st.activeSession !== null && st.callRoute === null) st.setCallRoute('earpiece');
  });
  fakeHost();
  await endDirectCall();
  clearCalls();
  spoken.length = 0;
  useVoiceStore.setState({ activeSession: null, callDirect: null, callPaused: null });
  usePresenceStore.setState({ hosts: {}, surfaceId: 's' } as never);
  useSettingsStore.setState({
    data: {
      preferences: {
        ...DEFAULT_SHARED_SETTINGS,
        directCall: { stt: { engine: 'device' }, tts: { engine: 'device' } },
      },
    },
  } as never);
  useChatStore.setState({
    chats: { c1: { chatId: 'c1', chatStatus: { state: 'running', since: 1 } } },
    timelines: { c1: [] },
  } as never);
});

async function start() {
  await startDirectCall('c1', {
    mod,
    mic: { start: async () => {}, stop: async () => {} },
    post: (async () => ({})) as never,
  });
  await flush();
}

describe('a call that starts while the agent is replying', () => {
  it('does not read what was already said, and reads the next reply', async () => {
    delta(4, 'Earlier text that was streaming. And more of it that is');
    await start();
    delta(4, ' still arriving. Done now.');
    final(4, 'Earlier text that was streaming. And more of it that is still arriving. Done now.');
    await flush();
    const afterInflight = [...spoken];
    delta(6, 'Here is the answer to you. Second sentence.');
    final(6, 'Here is the answer to you. Second sentence.');
    await flush();
    expect(spoken.slice(afterInflight.length).join(' ')).toContain('Here is the answer to you.');
    await endDirectCall();
  });

  it('reads the next reply when the call opened after tool entries, mid-reply', async () => {
    useChatStore.setState({
      timelines: {
        c1: [
          { seq: 2, at: 1, kind: 'message', role: 'assistant', content: 'Old.' },
          { seq: 3, at: 1, kind: 'tool', content: 'ls' },
        ],
      },
    } as never);
    await start();
    delta(4, 'In flight sentence one. Sentence two is long');
    await flush();
    final(4, 'In flight sentence one. Sentence two is long enough.');
    await flush();
    delta(6, 'Reply after. More.');
    final(6, 'Reply after. More.');
    await flush();
    expect(spoken.join(' ')).toContain('Reply after.');
    await endDirectCall();
  });

  it('reads the reply to a turn spoken while the in-flight reply was still arriving', async () => {
    let frame: (pcm: Int16Array) => void = () => {};
    const say = (ms: number, loud: boolean) => {
      for (let t = 0; t < ms; t += 20) {
        const f = new Int16Array(320);
        if (loud) for (let i = 0; i < f.length; i++) f[i] = Math.round(8000 * Math.sin(i / 3));
        frame(f);
      }
    };
    delta(4, 'Earlier text that was streaming. And more of it that is');
    await start('c1', {
      mod,
      mic: {
        start: async (f: (pcm: Int16Array) => void) => {
          frame = f;
        },
        stop: async () => {},
      },
      post: (async () => ({})) as never,
    });
    say(200, false);
    say(1500, true);
    say(800, false);
    await flush();
    // The host: the spoken turn lands mid-reply, the in-flight reply finishes, then the answer.
    apply({
      type: 'chat.message',
      chatId: 'c1',
      seq: 5,
      role: 'user',
      content: 'hello',
      midTurn: true,
    });
    delta(4, ' still arriving. Done now.');
    final(4, 'Earlier text that was streaming. And more of it that is still arriving. Done now.');
    delta(6, 'Here is the answer to you. Second sentence.');
    final(6, 'Here is the answer to you. Second sentence.');
    await flush();
    expect(spoken.join(' ')).toContain('Here is the answer to you.');
    expect(spoken.join(' ')).not.toContain('Earlier text');
    await endDirectCall();
  });
});

describe('read aloud and a call', () => {
  it('starting a call cuts a reply being read aloud', async () => {
    const { useReadAloud } = await import('../src/lib/readAloud');
    const stop = vi.spyOn(useReadAloud.getState(), 'stop');
    await start();
    expect(stop).toHaveBeenCalled();
    await endDirectCall();
  });
});
