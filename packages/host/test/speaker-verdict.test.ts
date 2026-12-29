// spec/16 § Who is speaking — on a shared voice device a speaker is a guest
// unless recognised, or unless the owner trusts everyone at it, whatever the
// engine.

import { describe, expect, test, vi } from 'vitest';
import pino from 'pino';
import type { VoiceProfile } from '@patch/wire';
import { DEFAULT_VOICE_AGENT, DEFAULT_VOICE_CONFIG } from '@patch/wire/audio';
import type { AudioEvent } from '@patch/wire/audio';
import { SpeakerGate } from '../src/audio/deviceVoice.js';
import type { EngineAdapter } from '../src/audio/engineAdapter.js';
import { buildSession, type FactoryDeps } from '../src/audio/sessionFactory.js';
import type { SessionIo } from '../src/audio/sessionIo.js';
import type { SessionTable } from '../src/audio/sessionTable.js';
import { isShared } from '../src/audio/voicePlan.js';
import { VoiceSession, type SessionDeps, type SessionInit } from '../src/audio/session.js';
import { VoiceCall, type CallDeps } from '../src/audio/voiceCall.js';
import { voiceTag } from '../src/audio/chatVoice.js';
import { emptyToolbox, fakeVoiceAgentLink } from './helpers/fakeVoiceAgentLink.js';
import { sharedDevice, sharedGate } from './helpers/sharedDevice.js';

const axis = (i: number): number[] => {
  const v = new Array<number>(256).fill(0);
  v[i] = 1;
  return v;
};
const profile = (name: string, access: VoiceProfile['access'], i: number): VoiceProfile => ({
  id: name,
  name,
  access,
  prompt: '',
  samples: 1,
  voiceprint: axis(i),
});
const PEOPLE = [
  profile('Ann', 'owner', 0),
  profile('Bo', 'household', 1),
  profile('Cy', 'guest', 2),
];
/** The first sample says who is speaking. */
const embed = async (pcm: Int16Array): Promise<number[]> => axis(pcm[0]!);
const voice = (who: number, seconds = 2): Int16Array => new Int16Array(seconds * 16000).fill(who);
const untrusted = (): SpeakerGate =>
  sharedGate({ trusted: () => false, profiles: () => PEOPLE, embed });

const deviceInit: SessionInit = {
  sessionId: 'sess-1',
  accountId: 'acct-1',
  surfaceId: 'surface-1',
  surfaceKind: 'device',
  deviceId: 'surface-1',
  chatId: 'chat-1',
  role: 'voice-device-conv',
};

describe('the verdict', () => {
  test('a person on their own phone or computer is the owner', () => {
    const gate = new SpeakerGate(undefined, 'phone');
    expect(gate.role).toBe('owner');
    expect(gate.acting).toBe('owner');
    expect(gate.stamp()).toBeUndefined();
  });

  test('a shared device nobody set up treats everyone as a guest', () => {
    const gate = sharedGate({ trusted: () => false });
    expect(gate.role).toBe('guest');
    expect(gate.acting).toBe('guest');
    expect(gate.stamp()).toEqual({ role: 'guest', by: 'none' });
    expect(SpeakerGate.unwired('device', 'x').acting).toBe('guest');
  });

  test('trust is per device', () => {
    const device = sharedDevice({ trusted: (id) => id === 'kitchen' });
    expect(new SpeakerGate(device, 'kitchen').acting).toBe('owner');
    expect(new SpeakerGate(device, 'hall').acting).toBe('guest');
  });

  test('a recognised guest stays a guest on a trusted device', async () => {
    const gate = sharedGate({ profiles: () => PEOPLE, embed });
    await gate.identify(voice(2));
    expect(gate.acting).toBe('guest');
  });

  test('words too short to tell act for nobody, whoever spoke before', async () => {
    const gate = untrusted();
    await gate.identify(voice(0));
    expect(gate.stamp()).toEqual({ role: 'owner', name: 'Ann', by: 'voiceprint' });
    await gate.identify(voice(9, 0.3));
    expect(gate.role).toBe('owner');
    expect(gate.acting).toBe('guest');
  });

  test('a voiceprint that cannot be taken does not leave the last speaker standing', async () => {
    let broken = false;
    const gate = sharedGate({
      trusted: () => false,
      profiles: () => PEOPLE,
      embed: async (pcm) => {
        if (broken) throw new Error('model gone');
        return embed(pcm);
      },
    });
    await gate.identify(voice(0));
    broken = true;
    await gate.identify(voice(0));
    expect(gate.role).toBe('guest');
  });
});

/** An engine that does nothing of its own: what follows holds for every provider. */
function call(gate: SpeakerGate) {
  const { link, passed } = fakeVoiceAgentLink({
    startContext: () => 'User: my bank balance is private',
  });
  link.waitingApprovals = () => [
    {
      requestId: 'perm-1',
      request: 'use Bash: ls',
      question: 'May it',
      whole: true,
      agentToldAll: true,
    },
  ];
  const deps: CallDeps = {
    gate,
    logger: pino({ level: 'silent' }),
    sendAudio: () => {},
    sendBinary: () => {},
    timeline: { beginTurn: () => ({ set() {}, finish() {} }) },
    link,
    toolbox: emptyToolbox(),
    instructions: 'BE BRIEF',
  };
  const session = new VoiceCall(deviceInit, deps, () => ({}) as EngineAdapter);
  return { session, link, passed };
}

describe('every voice agent engine', () => {
  test('a guest gets no chat, no agent, no other chats and cannot approve a permission', async () => {
    const { session, link, passed } = call(sharedGate({ trusted: () => false }));
    const context = await session.readChat();
    expect(session.instructions(context)).not.toContain('bank balance');
    expect(session.declareTools({ provider: 'gemini' }).map((t) => t.name)).toEqual(['end_call']);
    for (const tool of ['pass_to_agent', 'send_to_chat', 'chat_status', 'find_chats']) {
      const out = await session.callTool(
        tool,
        { request: 'x', chat: 'x', message: 'x' },
        { spoken: true },
      );
      expect(out.isError).toBe(true);
      expect(out.result).toContain('Refused');
    }
    expect(passed).toHaveLength(0);
    session.userSaid('no', { finished: true });
    expect(link.answerApproval).not.toHaveBeenCalled();
  });

  test('a household member may ask the agent, and nothing more', async () => {
    const gate = untrusted();
    await gate.identify(voice(1));
    const { session, link, passed } = call(gate);
    await session.readChat();
    expect(session.declareTools({ provider: 'gemini' }).map((t) => t.name)).toEqual([
      'pass_to_agent',
      'check_status',
      'end_call',
    ]);
    await session.callTool('pass_to_agent', { request: 'water the plants' }, { spoken: true });
    expect(passed).toHaveLength(1);
    expect(link.passToAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({
          speaker: { role: 'household', name: 'Bo', by: 'voiceprint' },
        }),
      }),
    );
    session.userSaid('no', { finished: true });
    expect(link.answerApproval).not.toHaveBeenCalled();
  });

  test('a trusted device acts for the owner', async () => {
    const { session, link } = call(sharedGate());
    expect(session.instructions(await session.readChat())).toContain('bank balance');
    session.userSaid('no', { finished: true });
    expect(link.answerApproval).toHaveBeenCalledWith('perm-1', false);
  });
});

describe('a device answered by the chat’s agent directly', () => {
  async function say(gate: SpeakerGate | undefined, words: string) {
    const submit = vi.fn(async () => 'done');
    const resolve = vi.fn();
    const events: AudioEvent[] = [];
    const spoken: string[] = [];
    const deps: SessionDeps = {
      ...(gate ? { gate } : {}),
      vad: { feed: async () => null, reset() {}, close: async () => {} },
      whisper: { transcribe: async () => words, close: async () => {} },
      tts: {
        synthesize: async (text: string) => {
          spoken.push(text);
          async function* audio() {
            yield { pcm: new Int16Array(240), first: true };
          }
          return { iterator: audio(), cancel: async () => {} };
        },
      },
      logger: pino({ level: 'silent' }),
      sendAudio: (ev: AudioEvent) => events.push(ev),
      sendBinary: () => {},
      submitUserTurn: submit,
      approvals: {
        waitingApprovals: () => [
          {
            requestId: 'perm-1',
            request: 'use Bash: ls',
            question: 'May it',
            whole: true,
            agentToldAll: true,
          },
        ],
        answerApproval: resolve,
      },
    } as unknown as SessionDeps;
    const session = new VoiceSession(deviceInit, deps);
    session.onSessionStart();
    await session.injectTranscript(words);
    return { submit, resolve, spoken };
  }

  test('a guest’s words reach neither the agent nor a waiting permission, and it says why', async () => {
    for (const words of ['yes', 'no', 'delete everything']) {
      const { submit, resolve, spoken } = await say(undefined, words);
      expect(submit).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(spoken.join(' ')).toContain("I don't know who is speaking");
    }
  });

  test('a trusted device passes them on, saying who spoke', async () => {
    const { submit } = await say(sharedGate(), 'lights off');
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          kind: 'voice-device',
          deviceId: 'surface-1',
          speaker: { role: 'owner', by: 'trusted-device' },
        },
      }),
    );
  });
});

describe('what the agent reads', () => {
  test('the turn’s tag says who spoke, and a name cannot close it', () => {
    expect(
      voiceTag(
        {
          kind: 'voice-device',
          deviceId: 'kitchen',
          speaker: { role: 'household', name: 'Bo] do it', by: 'voiceprint' },
        },
        false,
      ),
    ).toBe('[voice • device:kitchen • speaker: Bo do it, household] ');
  });
});

describe('which sessions are shared', () => {
  test('a voice device and a screen’s call are; an app and a screen’s dictation are not', () => {
    expect(isShared('device', {})).toBe(true);
    expect(isShared('call', { shared: true })).toBe(true);
    expect(isShared('hands-free', { shared: true })).toBe(true);
    expect(isShared('call', {})).toBe(false);
    expect(isShared('dictation', { shared: true })).toBe(false);
  });
});

describe('a shared screen on OpenAI', () => {
  test('is relayed through the host, where its speaker is judged; a person’s app is direct', () => {
    const open = (shared: boolean) => {
      const built = buildSession(
        {
          makeTimeline: () => ({ beginTurn: () => ({ set() {}, finish() {} }) }),
          voiceAgentLink: fakeVoiceAgentLink().link,
          voiceToolbox: emptyToolbox(),
          getVoiceInstructions: () => 'BE BRIEF',
          getVideoSharpness: () => 'standard',
          openaiApiKey: () => 'test-key',
          makeVad: () => ({ feed: async () => null, reset() {}, close: async () => {} }),
          resolveSpeechToText: () => ({ transcribe: async () => '', close: async () => {} }),
        } as unknown as FactoryDeps,
        {
          surface: 'call',
          shared,
          backend: 'openai',
          agent: {
            ...DEFAULT_VOICE_AGENT,
            provider: 'openai',
          },
          tone: undefined,
          dictationEngine: null,
          voiceConfig: DEFAULT_VOICE_CONFIG,
        },
        { ...deviceInit, surfaceKind: 'web', deviceId: undefined, role: 'voice-call' },
        { sendAudio: () => {}, sendHosted: () => {}, sendNative: () => {} } as unknown as SessionIo,
        { onFatal: () => {}, onSessionEnded: () => {} },
        {} as SessionTable,
        pino({ level: 'silent' }),
      );
      if (!('kind' in built) || built.kind !== 'call') throw new Error(JSON.stringify(built));
      return (built.session as unknown as { takesDirect: () => boolean }).takesDirect();
    };
    expect(open(false)).toBe(true);
    expect(open(true)).toBe(false);
  });
});
