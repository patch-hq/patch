// Whose reply a tool call came in (spec/07 § The voice agent and the chat's agent), over every provider and every
// order of what can happen. The providers are in-memory fakes: nothing here reaches one.

import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import type { AudioEvent } from '@patch/wire/audio';
import pino from 'pino';
import { describe, expect, test, vi } from 'vitest';
import { openElevenLabsAgent } from '../src/audio/elevenlabs-agent.js';
import { ElevenLabsAgentRegistry } from '../src/audio/elevenlabs-registry.js';
import { openGeminiLive } from '../src/audio/gemini-live.js';
import { openOpenAIDirect } from '../src/audio/openai-direct.js';
import { openOpenAIRealtime } from '../src/audio/openai-realtime.js';
import type { SessionInit } from '../src/audio/session.js';
import type { VoiceCall } from '../src/audio/voiceCall.js';
import { emptyToolbox, fakeVoiceAgentLink } from './helpers/fakeVoiceAgentLink.js';

const logger = pino({ level: 'silent' });
const PUSH = 'An agent wrote this.';
const AUDIO = Buffer.from(new Int16Array(24).fill(1000).buffer).toString('base64');

const init: SessionInit = {
  sessionId: 's',
  accountId: 'a',
  surfaceId: 'f',
  surfaceKind: 'web',
  chatId: 'chat-1',
  role: 'voice-call',
};

class FakeWs extends EventEmitter {
  sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {}
  ping(): void {}
}

/** What a provider sends for each thing that happens, in its own events. */
interface Provider {
  call: VoiceCall;
  passed: unknown[];
  /** How many pushes have reached the provider. */
  given(): number;
  /** Whether the last text it was given is kept out of its conversation, for a provider that can. */
  outOfBand?(): boolean;
  /** It is replying already, so it does not take the reply it was asked for. */
  refusesReply?(): void;
  speechStarts(): void;
  words(): void;
  /** What the sound turned out to be: nothing anyone said. */
  noWords(): void;
  replyStarts(): void;
  replyEnds(cut: boolean): void;
  toolCall(id: string): void;
}

function base() {
  const { link, passed } = fakeVoiceAgentLink();
  const events: AudioEvent[] = [];
  const ws = new FakeWs();
  const wsCtor = function () {
    return ws;
  } as never;
  const deps = {
    logger,
    sendAudio: (e: AudioEvent) => void events.push(e),
    sendBinary: () => undefined,
    timeline: { beginTurn: () => ({ set: () => undefined, finish: () => undefined }) },
    link,
    toolbox: emptyToolbox(),
    instructions: DEFAULT_VOICE_INSTRUCTIONS,
    apiKey: 'k',
    wsCtor,
    onSessionEnded: () => undefined,
  };
  const say = (msg: unknown): void => void ws.emit('message', JSON.stringify(msg), false);
  const given = (): number => ws.sent.filter((s) => s.includes(PUSH)).length;
  const up = async (call: VoiceCall, ready: () => void): Promise<void> => {
    call.onSessionStart();
    await vi.waitFor(() => expect(ws.listenerCount('open')).toBeGreaterThan(0), { interval: 1 });
    ws.emit('open');
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0), { interval: 1 });
    ready();
    await vi.waitFor(() => expect(call.getState()).toBe('listening'), { interval: 1 });
  };
  return { deps, events, passed, say, given, up, ws };
}
const HAND_OFF = { request: 'x' };

const PROVIDERS: Record<string, () => Promise<Provider>> = {
  'OpenAI Realtime': async () => {
    const { deps, passed, say, given, up, ws } = base();
    const call = openOpenAIRealtime(init, { ...deps, model: 'm' });
    await up(call, () => say({ type: 'session.updated' }));
    let item = 0;
    return {
      call,
      passed,
      given,
      outOfBand: () => JSON.parse(ws.sent.at(-1)!).response.conversation === 'none',
      refusesReply: () =>
        say({ type: 'error', error: { code: 'conversation_already_has_active_response' } }),
      speechStarts: () => say({ type: 'input_audio_buffer.speech_started', item_id: `u${++item}` }),
      words: () => {
        say({ type: 'input_audio_buffer.speech_stopped', item_id: `u${item}` });
        say({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: `u${item}`,
          transcript: 'do it',
        });
      },
      noWords: () =>
        say({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: `u${item}`,
          transcript: '',
        }),
      replyStarts: () => {
        say({ type: 'response.created' });
        say({ type: 'response.output_audio.delta', delta: AUDIO });
      },
      replyEnds: (cut) =>
        say({ type: 'response.done', response: { status: cut ? 'cancelled' : 'completed' } }),
      toolCall: (id) =>
        say({
          type: 'response.function_call_arguments.done',
          name: 'pass_to_agent',
          call_id: id,
          arguments: JSON.stringify(HAND_OFF),
        }),
    };
  },
  'OpenAI direct': async () => {
    const { deps, events, passed } = base();
    const call = openOpenAIDirect(init, {
      ...deps,
      model: 'm',
      fetchImpl: (async () => Response.json({ value: 'ek', expires_at: 1 })) as never,
    });
    const state = (to: 'listening' | 'transcribing' | 'speaking'): void =>
      call.onDirectFrame({ type: 'audio.state', sessionId: 's', state: to });
    call.onSessionStart();
    await vi.waitFor(
      () => expect(events.some((e) => e.type === 'audio.direct_session')).toBe(true),
      {
        interval: 1,
      },
    );
    state('listening');
    let item = 0;
    return {
      call,
      passed,
      given: () => events.filter((e) => e.type === 'audio.direct_say').length,
      outOfBand: () => events.some((e) => e.type === 'audio.direct_say' && e.verbatim),
      speechStarts: () => {
        item += 1;
        state('transcribing');
      },
      words: () =>
        call.onDirectFrame({
          type: 'audio.direct_transcript',
          sessionId: 's',
          role: 'user',
          itemId: `u${item}`,
          text: 'do it',
          final: true,
        }),
      noWords: () =>
        call.onDirectFrame({
          type: 'audio.direct_transcript',
          sessionId: 's',
          role: 'user',
          itemId: `u${item}`,
          text: '',
          final: true,
        }),
      replyStarts: () => state('speaking'),
      replyEnds: (cut) => {
        if (!cut) state('listening');
      },
      toolCall: (id) =>
        call.onDirectFrame({
          type: 'audio.direct_tool_call',
          sessionId: 's',
          callId: id,
          name: 'pass_to_agent',
          arguments: JSON.stringify(HAND_OFF),
        }),
    };
  },
  'Gemini Live': async () => {
    const { deps, passed, say, given, up } = base();
    const call = openGeminiLive(init, { ...deps, videoSharpness: 'low' });
    await up(call, () => say({ setupComplete: {} }));
    return {
      call,
      passed,
      given,
      // It says nothing of speech before its words, but for one that interrupts it.
      speechStarts: () => undefined,
      words: () => say({ serverContent: { inputTranscription: { text: 'do it' } } }),
      noWords: () => say({ serverContent: { inputTranscription: { text: '<noise>' } } }),
      replyStarts: () =>
        say({ serverContent: { modelTurn: { parts: [{ inlineData: { data: AUDIO } }] } } }),
      replyEnds: (cut) => {
        if (cut) say({ serverContent: { interrupted: true } });
        say({ serverContent: { turnComplete: true } });
      },
      toolCall: (id) =>
        say({ toolCall: { functionCalls: [{ id, name: 'pass_to_agent', args: HAND_OFF }] } }),
    };
  },
  ElevenLabs: async () => {
    const { deps, passed, say, given, up } = base();
    let n = 0;
    const call = openElevenLabsAgent(init, {
      ...deps,
      agents: new ElevenLabsAgentRegistry(join(AGENTS, `${++made}.json`), logger),
      llm: 'l',
      fetchImpl: (async (url: string) => {
        if (url.includes('/tools')) return Response.json({ id: `t${++n}` });
        if (url.includes('/agents/create')) return Response.json({ agent_id: 'a' });
        return Response.json({ signed_url: 'wss://signed.example/' });
      }) as never,
    });
    await up(call, () =>
      say({
        type: 'conversation_initiation_metadata',
        conversation_initiation_metadata_event: {
          conversation_id: 'c',
          agent_output_audio_format: 'pcm_24000',
          user_input_audio_format: 'pcm_16000',
        },
      }),
    );
    return {
      call,
      passed,
      given,
      speechStarts: () => say({ type: 'vad_score', vad_score_event: { vad_score: 1 } }),
      words: () =>
        say({ type: 'user_transcript', user_transcription_event: { user_transcript: 'do it' } }),
      noWords: () =>
        say({ type: 'user_transcript', user_transcription_event: { user_transcript: '...' } }),
      replyStarts: () => say({ type: 'audio', audio_event: { audio_base_64: AUDIO, event_id: 1 } }),
      replyEnds: (cut) =>
        say(
          cut
            ? { type: 'interruption', interruption_event: { event_id: 1 } }
            : { type: 'agent_response_complete', agent_response_complete_event: { event_id: 1 } },
        ),
      toolCall: (id) =>
        say({
          type: 'client_tool_call',
          client_tool_call: { tool_name: 'pass_to_agent', tool_call_id: id, parameters: HAND_OFF },
        }),
    };
  },
};
const AGENTS = mkdtempSync(join(tmpdir(), 'patch-whose-'));
let made = 0;

type Step = 'push' | 'speak' | 'words' | 'reply' | 'end' | 'tool';

/** Every order of up to `length` steps that can happen and ends in a tool call. `speak` over a reply is the barge-in. */
function orders(length: number): Step[][] {
  const found: Step[][] = [];
  const grow = (
    steps: Step[],
    s: { pushes: number; speaking: boolean; owed: boolean; replying: boolean },
  ): void => {
    if (steps.at(-1) === 'tool') found.push(steps);
    if (steps.length === length) return;
    const go = (step: Step, next: Partial<typeof s>): void =>
      grow([...steps, step], { ...s, ...next });
    if (s.pushes < 2) go('push', { pushes: s.pushes + 1, owed: true });
    if (!s.speaking) go('speak', { speaking: true, replying: false });
    else go('words', { speaking: false, owed: true });
    if (s.owed && !s.speaking && !s.replying) go('reply', { replying: true, owed: false });
    if (s.replying) {
      go('end', { replying: false });
      go('tool', {});
    } else if (s.owed && !s.speaking) go('tool', { replying: true, owed: false });
  };
  grow([], { pushes: 0, speaking: false, owed: false, replying: false });
  return found;
}

type Said = 'person' | 'push';

/** Plays `steps`; each tool call as whether it should pass (whether the reply it is in answers the person) and did. */
async function play(p: Provider, steps: Step[]): Promise<Array<{ should: boolean; did: boolean }>> {
  /** What the provider was told and no reply has answered yet, and what the reply now going answers. */
  let unanswered: Said[] = [];
  let answering: Said[] | null = null;
  /** What a reply that called a tool was answering: the next one goes on with it. */
  let goesOn: Said[] = [];
  let given = 0;
  const settle = async (): Promise<void> => {
    await new Promise((r) => setImmediate(r));
    for (; given < p.given(); given++) unanswered.push('push');
  };
  const begin = (): boolean => {
    if (answering !== null) return true;
    if (unanswered.length + goesOn.length === 0) return false;
    answering = [...goesOn, ...unanswered];
    goesOn = [];
    unanswered = [];
    return true;
  };
  const calls: Array<{ should: boolean; did: boolean }> = [];
  for (const [i, step] of steps.entries()) {
    if (step === 'push') p.call.pushMessage(PUSH, { handoffSettled: true });
    else if (step === 'speak') {
      const over = answering !== null;
      p.speechStarts();
      if (over) p.replyEnds(true);
      answering = null;
    } else if (step === 'words') {
      p.words();
      unanswered.push('person');
      goesOn = [];
    } else if (step === 'reply') {
      // The push is still held by the call: there is nothing to reply to.
      if (!begin()) return calls;
      p.replyStarts();
    } else if (step === 'end') {
      p.replyEnds(false);
      answering = null;
    } else {
      const starting = answering === null;
      if (!begin()) return calls;
      if (starting) p.replyStarts();
      const before = p.passed.length;
      p.toolCall(`c${i}`);
      await settle();
      calls.push({ should: answering!.includes('person'), did: p.passed.length > before });
      p.replyEnds(false);
      goesOn = answering!;
      answering = null;
    }
    await settle();
  }
  return calls;
}

describe.each(Object.entries(PROVIDERS))('%s', (_name, open) => {
  test('a tool call passes in every reply to the person, and in none to pushed text alone', async () => {
    const wrong: string[] = [];
    let passed = 0;
    let refused = 0;
    for (const steps of orders(7)) {
      const p = await open();
      for (const { should, did } of await play(p, steps)) {
        if (should !== did) wrong.push(`${steps.join(' ')}: ${should ? 'refused' : 'passed'}`);
        else if (did) passed += 1;
        else refused += 1;
      }
      await p.call.close('test');
    }
    expect([...new Set(wrong)]).toEqual([]);
    expect(Math.min(passed, refused)).toBeGreaterThan(20);
  }, 60_000);

  test.each(['after the reply to it', 'over the reply to it'])(
    'pushed text cannot act on a noise %s; the person’s own words after it do',
    async (when) => {
      const p = await open();
      const settled = () => new Promise((r) => setTimeout(r, 20));
      p.call.pushMessage(PUSH, { handoffSettled: true });
      p.replyStarts();
      const over = when === 'over the reply to it';
      if (!over) p.replyEnds(false);
      p.speechStarts();
      if (over) p.replyEnds(true);
      p.replyStarts();
      p.toolCall('before it is known to be noise');
      await settled();
      p.noWords();
      p.toolCall('after');
      await settled();
      expect(p.passed).toEqual([]);
      p.replyEnds(false);
      p.speechStarts();
      p.words();
      p.replyStarts();
      p.toolCall('asked for');
      await vi.waitFor(() => expect(p.passed).toHaveLength(1));
      await p.call.close('test');
    },
  );

  test('a line an agent has said into the call is not put to the voice as a turn', async () => {
    const p = await open();
    const said: string[] = [];
    p.call.deps.readOut = async (text) => said.push(text) > 0;
    await p.call.speak(PUSH);
    // OpenAI reads it out in a reply of its own, kept out of the conversation.
    if (!p.outOfBand) expect([said, p.given()]).toEqual([[PUSH], 0]);
    else expect([said, p.outOfBand()]).toEqual([[], true]);
    await p.call.close('test');
  });
});

describe('what each provider can tell', () => {
  test('OpenAI starting a reply to the person as a push is sent: its call passes, and the push’s own later does not', async () => {
    const p = await PROVIDERS['OpenAI Realtime']!();
    p.call.pushMessage(PUSH, { handoffSettled: true });
    p.speechStarts();
    p.replyStarts();
    p.toolCall('c1');
    p.words();
    await vi.waitFor(() => expect(p.passed).toHaveLength(1));
    p.refusesReply!();
    p.replyEnds(false);
    p.replyStarts();
    p.toolCall('c2');
    await new Promise((r) => setTimeout(r, 20));
    expect(p.passed).toHaveLength(1);
    await p.call.close('test');
  });

  test.each([
    ['OpenAI Realtime', 0],
    ['ElevenLabs', 1],
  ])(
    '%s: words over a push’s own reply, which then calls a tool: %i passed',
    async (name, passed) => {
      const p = await PROVIDERS[name]!();
      p.call.pushMessage(PUSH, { handoffSettled: true });
      p.replyStarts();
      p.speechStarts();
      if (name === 'ElevenLabs') p.words();
      p.toolCall('c1');
      await new Promise((r) => setTimeout(r, 20));
      expect(p.passed).toHaveLength(passed);
      await p.call.close('test');
    },
  );
});
