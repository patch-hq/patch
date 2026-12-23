// spec/07 § The voice agent and the chat's agent / § Voice instructions /
// § Keeping voice and text as one conversation / § Barge-in — the parts of a
// voice agent call that are the same on every provider.

import { SpeakerGate } from '../src/audio/deviceVoice.js';
import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import type { AudioEvent } from '@patch/wire/audio';
import {
  heardPart,
  startContextText,
  voiceAgentInstructions,
  SPOKEN_REPLY_RULE,
  voiceAgentTools,
  PASS_TO_AGENT_TOOL_NAME,
  SEND_TO_CHAT_TOOL_NAME,
  type StartFacts,
} from '../src/audio/voiceAgent.js';
import {
  GOODBYE_MAX_MS,
  VoiceAgentCall,
  type VoiceAgentEngine,
} from '../src/audio/voiceAgentCall.js';
import { fromSentenceStart, SpokenReply, unspokenAfter } from '../src/audio/spokenReply.js';
import { emptyToolbox, fakeVoiceAgentLink } from './helpers/fakeVoiceAgentLink.js';

const logger = pino({ level: 'silent' });

describe('voice instructions', () => {
  test('the default says what the voice is and gives no tone directions', () => {
    expect(DEFAULT_VOICE_INSTRUCTIONS).toMatch(/voice of this chat/);
    expect(DEFAULT_VOICE_INSTRUCTIONS).toMatch(/not an assistant meeting them for the first time/);
    expect(DEFAULT_VOICE_INSTRUCTIONS).not.toMatch(/warm|concise|friendly|cheerful|tone/i);
  });

  test('instructions, then extra user text, then tone, then start context — then the spoken-reply rule', () => {
    expect(
      voiceAgentInstructions({
        instructions: 'Mine.',
        extra: ['Spoken aloud.'],
        tone: 'Calm.',
        startContext: 'CHAT',
      }),
    ).toBe(`Mine.\n\nSpoken aloud.\n\nCalm.\n\nCHAT\n\n${SPOKEN_REPLY_RULE}`);
    expect(voiceAgentInstructions({ instructions: 'Mine.', tone: '  ' })).toBe(
      `Mine.\n\n${SPOKEN_REPLY_RULE}`,
    );
    expect(SPOKEN_REPLY_RULE).toMatch(/no emoji.*markdown/);
  });

  test('everything about a tool is in its description', () => {
    const tools = voiceAgentTools({ handoff: 'auto', lookBack: true, switchChat: true });
    const pass = tools.find((t) => t.name === PASS_TO_AGENT_TOOL_NAME)!;
    expect(pass.description).toMatch(/answers "received" at once/);
    expect(pass.description).toMatch(/relay it as that message instructs/);
    expect(tools.map((t) => t.name)).toEqual([
      PASS_TO_AGENT_TOOL_NAME,
      'check_status',
      'look_back',
      'find_chats',
      'list_open_chats',
      'chat_status',
      'send_to_chat',
      'end_call',
      'switch_chat',
    ]);
  });
});

describe('start context', () => {
  const at = Date.UTC(2026, 10, 27, 14, 5);
  const facts: StartFacts = {
    name: 'Train times',
    goal: 'Get to Leeds by noon',
    openQuestions: ['Which day?'],
    recent: [
      { role: 'user', text: 'when is my train', at },
      { role: 'assistant', text: 'the 09:14', at: at + 60_000 },
    ],
  };

  test('name, goal, open questions, the last messages with their times, and look back', () => {
    const text = startContextText(facts, at + 120_000);
    expect(text).toContain('Chat: Train times');
    expect(text).toContain('Goal: Get to Leeds by noon');
    expect(text).toContain('Questions to the user still open:\n- Which day?');
    expect(text).toMatch(/\] User: when is my train\n\[.*\] Agent: the 09:14/);
    expect(text).toContain('look_back');
    expect(text).not.toContain('Catch-up');
  });

  test('a giant message is cut, and says where to find the rest', () => {
    const big = startContextText(
      { ...facts, recent: [{ role: 'assistant', text: 'x'.repeat(20_000), at }] },
      at,
    );
    expect(big.length).toBeLessThan(10_000);
    expect(big).toContain('(cut; look_back for more)');
  });
});

describe('heardPart', () => {
  test('cuts at a word boundary in proportion to what played', () => {
    expect(heardPart('one two three four', 500, 1000)).toBe('one two…');
    expect(heardPart('one two three four', 1000, 1000)).toBe('one two three four');
    expect(heardPart('one two', 0, 1000)).toBe('');
  });
});

describe('SpokenReply', () => {
  /** What the chat's one message for the reply says after each change. */
  const writer = () => {
    const log: string[] = [];
    let begun = 0;
    return {
      log,
      begins: () => begun,
      begin: () => {
        begun += 1;
        return {
          // What the message shows: what was said, then `⟨…⟩` for what was not said yet.
          set: (t: string, unspoken = '') => log.push(unspoken === '' ? t : `${t}⟨${unspoken}⟩`),
          finish: () => {},
        };
      },
    };
  };

  test('is one message from its first word, changed in place as more words arrive', () => {
    const w = writer();
    const reply = new SpokenReply(w.begin);
    reply.append('hello');
    reply.append(' there\n\nsecond paragraph');
    reply.end();
    expect(w.begins()).toBe(1);
    // No audio is coming for it: the words are said as soon as they are all in.
    expect(w.log).toEqual([
      '⟨hello⟩',
      '⟨hello there\n\nsecond paragraph⟩',
      'hello there\n\nsecond paragraph',
    ]);
  });

  test('words not yet spoken are unspoken; they are said as the audio plays', () => {
    vi.useFakeTimers();
    try {
      const w = writer();
      const reply = new SpokenReply(w.begin);
      reply.append('one two three four');
      expect(w.log.at(-1)).toBe('⟨one two three four⟩');
      reply.audio(48_000); // two seconds
      reply.end();
      vi.advanceTimersByTime(1_000);
      expect(w.log.at(-1)).toBe('one two⟨ three four⟩');
      vi.advanceTimersByTime(1_500);
      expect(w.log.at(-1)).toBe('one two three four');
      expect(reply.playing()).toBe(false);
      const n = w.log.length;
      vi.advanceTimersByTime(5_000);
      expect(w.log).toHaveLength(n);
    } finally {
      vi.useRealTimers();
    }
  });

  test('unspoken is the rest from the start of the sentence being said, and nothing once the reply is cut or played out', () => {
    vi.useFakeTimers();
    try {
      const reply = new SpokenReply(writer().begin);
      reply.append('One two. Three four five six seven.');
      expect(reply.unspoken()).toBe('One two. Three four five six seven.');
      reply.audio(48_000);
      reply.end();
      // Half heard: inside the second sentence, which is said again whole.
      vi.advanceTimersByTime(1_000);
      expect(reply.unspoken()).toBe('Three four five six seven.');
      reply.cut();
      expect(reply.unspoken()).toBe('');

      const played = new SpokenReply(writer().begin);
      played.append('one two');
      played.audio(24_000);
      played.end();
      vi.advanceTimersByTime(2_000);
      expect(played.unspoken()).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  test('fromSentenceStart: the sentence being said is said again whole, one heard to its end is not', () => {
    const words = 'First one here. Second one goes on! Third? Last line\nnext line';
    expect(fromSentenceStart(words, '')).toBe(words);
    expect(fromSentenceStart(words, 'First one')).toBe(words);
    expect(fromSentenceStart(words, 'First one here.')).toBe(
      'Second one goes on! Third? Last line\nnext line',
    );
    expect(fromSentenceStart(words, 'First one here. Second one goes')).toBe(
      'Second one goes on! Third? Last line\nnext line',
    );
    expect(
      fromSentenceStart(words, 'First one here. Second one goes on! Third? Last line\nne'),
    ).toBe('next line');
  });

  test('what was said never un-says itself while it plays', () => {
    vi.useFakeTimers();
    try {
      const w = writer();
      const reply = new SpokenReply(w.begin);
      reply.append('one two three four');
      reply.audio(24_000);
      vi.advanceTimersByTime(750);
      expect(w.log.at(-1)).toBe('one two⟨ three four⟩');
      // More audio arrives for the same words: the share heard drops, the words said stay said.
      reply.audio(48_000);
      vi.advanceTimersByTime(250);
      expect(w.log.at(-1)).toBe('one two⟨ three four⟩');
      reply.end();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a cut while it plays cuts the same message to what was heard, even after the provider finished it', () => {
    vi.useFakeTimers();
    try {
      const w = writer();
      const reply = new SpokenReply(w.begin);
      reply.append('one two three four');
      reply.audio(24_000);
      reply.end();
      vi.advanceTimersByTime(500);
      expect(reply.playing()).toBe(true);
      expect(reply.cut()).toBe(500);
      expect(w.begins()).toBe(1);
      expect(w.log.at(-1)).toBe('one two…⟨ three four⟩');
      const n = w.log.length;
      vi.advanceTimersByTime(1_000);
      expect(w.log).toHaveLength(n);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a provider's account of what was heard is the text, marked as cut", () => {
    const w = writer();
    const reply = new SpokenReply(w.begin);
    reply.append('one two three four');
    reply.audio(24_000);
    expect(reply.stop()).not.toBeNull();
    reply.cutAs('one two three');
    expect(w.log.at(-1)).toBe('one two three…⟨ four⟩');
    reply.append(' more');
    expect(w.log.at(-1)).toBe('one two three…⟨ four⟩');
  });

  test('cut before its words arrived: cut as far as heard when they come', () => {
    vi.useFakeTimers();
    try {
      const w = writer();
      const reply = new SpokenReply(w.begin);
      reply.audio(24_000);
      vi.advanceTimersByTime(500);
      reply.cut();
      expect(w.log).toEqual([]);
      reply.append('one two three four');
      expect(w.log).toEqual(['one two…⟨ three four⟩']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('unspokenAfter', () => {
  test('is what follows the heard words, spacing apart', () => {
    expect(unspokenAfter('one two\n\nthree four', 'one two…')).toBe('\n\nthree four');
    expect(unspokenAfter('one two three', 'one   two three')).toBe('');
    expect(unspokenAfter('one two three', '')).toBe('one two three');
  });

  test('is nothing when the heard words are not a start of the reply', () => {
    expect(unspokenAfter('one two three', 'one deux')).toBe('');
  });
});

describe('VoiceAgentCall', () => {
  function makeCall(link = fakeVoiceAgentLink().link, callReason?: string) {
    const events: AudioEvent[] = [];
    const call = new VoiceAgentCall({
      gate: SpeakerGate.unwired('web', 'surface-1'),
      ...(callReason !== undefined ? { callReason } : {}),
      link,
      toolbox: emptyToolbox(),
      sessionId: 's1',
      chatId: 'chat-1',
      source: { kind: 'voice-app', surfaceKind: 'web', sessionId: 's1' },
      logger,
      sendAudio: (e) => events.push(e),
    });
    let idle = true;
    const spoken: string[] = [];
    const engine: VoiceAgentEngine = {
      speakAbout: (t) => spoken.push(t),
      isIdle: () => idle,
      playbackLeftMs: () => 0,
      unspoken: () => '',
      reloadTools: () => null,
    };
    return { call, events, engine, spoken, setIdle: (v: boolean) => (idle = v) };
  }

  test("an agent's call: its reason ends the start context, and the voice opens with it first", async () => {
    const { call, engine, spoken } = makeCall(undefined, 'The deploy failed; roll back?');
    expect(await call.startContext()).toMatch(
      /The chat's agent called the user: The deploy failed; roll back\?$/,
    );
    call.push('an answer that landed meanwhile');
    call.attach(engine);
    expect(spoken[0]).toMatch(/^The chat's agent called the user and they have just answered/);
    expect(spoken[0]).toContain('The deploy failed; roll back?');
  });

  test('a tool is refused an argument it does not take, naming the ones it does', async () => {
    const { call, engine } = makeCall();
    await call.loadTools();
    call.tools({ provider: 'openai', handoff: 'always', lookBack: false, switchChat: false });
    call.attach(engine);
    const answer = await call.runTool(PASS_TO_AGENT_TOOL_NAME, { request: 'x', urgent: 'yes' });
    expect(answer).toContain('"urgent"');
    expect(answer).toContain('request');
    expect(answer).not.toBe('received');
  });

  test('pushes wait for a quiet line and go out one at a time, in order', () => {
    const { call, engine, spoken, setIdle } = makeCall();
    call.push('first');
    call.attach(engine);
    expect(spoken).toEqual(['first']);
    setIdle(false);
    call.push('second');
    call.push('third');
    expect(spoken).toEqual(['first']);
    setIdle(true);
    call.flush();
    expect(spoken).toEqual(['first', 'second']);
    call.flush();
    expect(spoken).toEqual(['first', 'second', 'third']);
  });

  test('a hand-off stays open until its answer has been spoken', async () => {
    const { call, engine, setIdle, events } = makeCall();
    call.attach(engine);
    expect(await call.runTool(PASS_TO_AGENT_TOOL_NAME, { request: 'x' })).toBe('received');
    // The device is told, so it plays the passed to agent sound.
    expect(events).toContainEqual({ type: 'audio.passed_to_agent', sessionId: 's1' });
    expect(call.openHandoffs()).toBe(1);
    setIdle(false);
    call.push('answer', { handoffSettled: true });
    expect(call.openHandoffs()).toBe(1);
    setIdle(true);
    call.flush();
    expect(call.openHandoffs()).toBe(0);
  });

  test('send_to_chat answers sent at once; the chat’s reply is pushed once, labelled with its name', async () => {
    let reply!: (text: string) => void;
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: new Promise<string>((r) => (reply = r)),
      }),
    });
    const { call, engine, spoken, events } = makeCall(link);
    call.attach(engine);
    expect(
      await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'run tests' }),
    ).toBe('sent');
    expect(events).toContainEqual({ type: 'audio.passed_to_agent', sessionId: 's1' });
    expect(call.openHandoffs()).toBe(1);
    expect(spoken).toEqual([]);
    reply('All 212 tests pass.');
    await vi.waitFor(() => expect(spoken).toHaveLength(1));
    expect(spoken[0]).toContain('Chat: Laptop build');
    expect(spoken[0]).toContain('run tests');
    expect(spoken[0]).toContain('All 212 tests pass.');
    // The reply says when it came.
    expect(spoken[0]).toMatch(/Replied: \d\d:\d\d [A-Z]+, just now/);
    expect(call.openHandoffs()).toBe(0);
    call.flush();
    expect(spoken).toHaveLength(1);
  });

  test('send_to_chat to a busy chat answers queued behind the current turn, never a refusal', async () => {
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Delivery Monitor Setup',
        queued: true,
        reply: new Promise<string>(() => {}),
      }),
    });
    const { call, engine } = makeCall(link);
    call.attach(engine);
    for (const message of ['one', 'two']) {
      expect(await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'delivery', message })).toBe(
        'queued behind the current turn',
      );
    }
    expect(call.openHandoffs()).toBe(2);
  });

  test('send_to_chat to a chat on an offline computer answers queued, with no hand-off waiting', async () => {
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Fix execution steps',
        queued: false,
        offline: true,
      }),
    });
    const { call, engine } = makeCall(link);
    call.attach(engine);
    expect(await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'fix', message: 'go' })).toBe(
      "queued: Fix execution steps's computer is offline; it will get this when it's back",
    );
    expect(call.openHandoffs()).toBe(0);
  });

  test('an answer queued but not yet spoken when the call ends reaches the user', async () => {
    let reply!: (text: string) => void;
    const { link, afterHangup } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: new Promise<string>((r) => (reply = r)),
      }),
    });
    const { call, engine, spoken, setIdle } = makeCall(link);
    call.attach(engine);
    await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'run tests' });
    setIdle(false);
    reply('All 212 tests pass.');
    await vi.waitFor(() => expect(call.pendingPushes()).toBe(1));
    call.close();
    expect(afterHangup).toHaveLength(1);
    expect(afterHangup[0]!.text).toBe('Laptop build replied: All 212 tests pass.');
    expect(spoken).toEqual([]);
  });

  test('a provider session limit keeps queued answers for the next session', async () => {
    let reply!: (text: string) => void;
    const { link, afterHangup } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: new Promise<string>((r) => (reply = r)),
      }),
    });
    const { call, engine, setIdle } = makeCall(link);
    call.attach(engine);
    await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'run tests' });
    setIdle(false);
    reply('ok');
    await vi.waitFor(() => expect(call.carry().pushes).toHaveLength(1));
    call.close('provider_session_limit');
    expect(afterHangup).toEqual([]);
  });

  test('a chat’s reply that lands after the call ended reaches the user, in plain words', async () => {
    let reply!: (text: string) => void;
    const { link, afterHangup } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: new Promise<string>((r) => (reply = r)),
      }),
    });
    const { call, engine, spoken } = makeCall(link);
    call.attach(engine);
    await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'run tests' });
    call.close();
    reply('All 212 tests pass.');
    await vi.waitFor(() => expect(afterHangup).toHaveLength(1));
    expect(afterHangup[0]).toEqual({
      chatId: 'chat-1',
      text: 'Laptop build replied: All 212 tests pass.',
    });
    expect(spoken).toEqual([]);
  });

  test('a chat that fails to answer after the call ended reaches the user as a failure', async () => {
    let fail!: (err: Error) => void;
    const { link, afterHangup } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: new Promise<string>((_, reject) => (fail = reject)),
      }),
    });
    const { call, engine } = makeCall(link);
    call.attach(engine);
    await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'x' });
    call.close();
    fail(new Error('rate limited'));
    await vi.waitFor(() => expect(afterHangup).toHaveLength(1));
    expect(afterHangup[0]!.text).toBe('Laptop build could not answer: rate limited');
  });

  test('a push with nothing to say after hang-up is dropped, not sent', () => {
    const { link, afterHangup } = fakeVoiceAgentLink();
    const { call, engine } = makeCall(link);
    call.attach(engine);
    call.close();
    call.push('an unprompted reply');
    expect(afterHangup).toEqual([]);
  });

  test('a provider session limit carries the call on: its chat, owed hand-offs and waiting answers', async () => {
    const { call, engine, setIdle } = makeCall();
    call.attach(engine);
    await call.runTool(PASS_TO_AGENT_TOOL_NAME, { request: 'x' });
    setIdle(false);
    call.push('an answer waiting for a quiet line', { handoffSettled: true });
    call.setChat('chat-2');
    const carry = call.carry();
    expect(carry).toMatchObject({ chatId: 'chat-2', openHandoffs: 1 });
    expect(carry.pushes).toHaveLength(1);

    // The next provider session starts from it and speaks what was waiting.
    const events: AudioEvent[] = [];
    const next = new VoiceAgentCall({
      gate: SpeakerGate.unwired('web', 'surface-1'),
      link: fakeVoiceAgentLink().link,
      toolbox: emptyToolbox(),
      sessionId: 's1',
      chatId: 'chat-1',
      source: { kind: 'voice-app', surfaceKind: 'web', sessionId: 's1' },
      logger,
      sendAudio: (e) => events.push(e),
      carry,
    });
    const spoken: string[] = [];
    next.attach({
      speakAbout: (t) => spoken.push(t),
      isIdle: () => true,
      playbackLeftMs: () => 0,
      unspoken: () => '',
    });
    expect(next.chatId).toBe('chat-2');
    expect(spoken).toEqual(['an answer waiting for a quiet line']);
    expect(next.openHandoffs()).toBe(0);
  });

  test('a reply with no answer in it is a receipt: nothing is pushed and the send closes', async () => {
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: Promise.resolve('  '),
      }),
    });
    const { call, engine, spoken } = makeCall(link);
    call.attach(engine);
    await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'x' });
    await vi.waitFor(() => expect(call.openHandoffs()).toBe(0));
    expect(spoken).toEqual([]);
  });

  test('a chat that fails to answer is pushed as a failure, never as an answer', async () => {
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => ({
        ok: true,
        name: 'Laptop build',
        queued: false,
        reply: Promise.reject(new Error('rate limited')),
      }),
    });
    const { call, engine, spoken } = makeCall(link);
    call.attach(engine);
    await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'x' });
    await vi.waitFor(() => expect(spoken).toHaveLength(1));
    expect(spoken[0]).toContain('It failed:');
    expect(spoken[0]).toContain('rate limited');
  });

  test('a name that is not one chat comes back to the voice and opens nothing', async () => {
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => ({ ok: false, message: 'Several chats match "bus".' }),
    });
    const { call, events } = makeCall(link);
    expect(await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'bus', message: 'x' })).toBe(
      'Several chats match "bus".',
    );
    expect(call.openHandoffs()).toBe(0);
    expect(events).toEqual([]);
  });

  test('a tool that refuses shows as a failed tool box carrying the reason, and the voice hears the reason as it is', async () => {
    const refusal = `"Voice e2e target" is this call's own chat: pass it to the chat's agent instead.`;
    const { link, calls } = fakeVoiceAgentLink({
      sendToChat: async () => ({ ok: false, message: refusal }),
    });
    const { call, events } = makeCall(link);
    expect(await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'self', message: 'x' })).toBe(
      refusal,
    );
    expect(calls).toContainEqual(expect.stringContaining(`:error:${refusal}`));
    expect(calls.some((c) => c.includes(':ok:'))).toBe(false);
    // Not a fault: nothing goes on the call bar.
    expect(events).toEqual([]);
  });

  test('a refused argument is a failed tool box too', async () => {
    const { link, calls } = fakeVoiceAgentLink();
    const { call } = makeCall(link);
    await call.runTool('find_chats', { query: 'bus', scope: 'sideways' });
    expect(calls).toContainEqual(
      expect.stringMatching(/tool-result:.*:error:scope must be active/),
    );
  });

  test('a message that was not delivered is an error on the call', async () => {
    const { link } = fakeVoiceAgentLink({
      sendToChat: async () => {
        throw new Error('host offline');
      },
    });
    const { call, events } = makeCall(link);
    expect(await call.runTool(SEND_TO_CHAT_TOOL_NAME, { chat: 'laptop', message: 'x' })).toMatch(
      /host offline/,
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'audio.error', code: 'voice_tool_failed' }),
    );
    expect(call.openHandoffs()).toBe(0);
  });

  test('end call waits for the reply to end, which the engine signals by flushing', async () => {
    const { link } = fakeVoiceAgentLink();
    const { call, engine, setIdle } = makeCall(link);
    call.attach(engine);
    setIdle(false);
    const ending = call.runTool('end_call', {});
    await new Promise((r) => setTimeout(r, 50));
    expect(link.endCall).not.toHaveBeenCalled();
    setIdle(true);
    call.flush();
    await expect(ending).resolves.toBe('The call has ended.');
    expect(link.endCall).toHaveBeenCalledWith('s1');
  });

  test('a goodbye that never ends is bounded: the call ends anyway', async () => {
    vi.useFakeTimers();
    try {
      const { link } = fakeVoiceAgentLink();
      const { call, engine, setIdle } = makeCall(link);
      call.attach(engine);
      setIdle(false);
      const ending = call.runTool('end_call', {});
      await vi.advanceTimersByTimeAsync(GOODBYE_MAX_MS - 1);
      expect(link.endCall).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(ending).resolves.toBe('The call has ended.');
    } finally {
      vi.useRealTimers();
    }
  });

  test('end call waits for the goodbye to have played, then hangs up through the host', async () => {
    const { link } = fakeVoiceAgentLink();
    const { call, engine } = makeCall(link);
    let left = 250;
    call.attach({ ...engine, playbackLeftMs: () => left });
    const ending = call.runTool('end_call', {});
    await new Promise((r) => setTimeout(r, 120));
    expect(link.endCall).not.toHaveBeenCalled();
    left = 0;
    await expect(ending).resolves.toBe('The call has ended.');
    expect(link.endCall).toHaveBeenCalledWith('s1');
  });

  test('switch chat moves the call and answers with the new chat as it stands', async () => {
    const { link } = fakeVoiceAgentLink({
      switchChat: async () => ({
        ok: true,
        chatId: 'chat-2',
        name: 'Garden',
        context: 'Chat: Garden',
      }),
    });
    const { call } = makeCall(link);
    const answer = await call.runTool('switch_chat', { chat: 'garden' });
    expect(call.chatId).toBe('chat-2');
    expect(answer).toContain('The call is now on the chat "Garden"');
    expect(answer).toContain('Chat: Garden');
  });

  test('switch chat carries the note to the new chat, and nothing when there is none', async () => {
    const switchChat = vi.fn(async () => ({
      ok: true as const,
      chatId: 'chat-2',
      name: 'Manager',
      context: 'Chat: Manager',
    }));
    const { link } = fakeVoiceAgentLink({ switchChat });
    const { call } = makeCall(link);
    await call.runTool('switch_chat', { chat: 'manager', message: 'the curtains are done' });
    expect(switchChat).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'manager',
      'the curtains are done',
    );
    await call.runTool('switch_chat', { chat: 'garden' });
    expect(switchChat).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'garden',
      undefined,
    );
  });
});

describe('relayPush', () => {
  test('hands the voice the content with the skip list dropped (spec/07 § What a call skips)', async () => {
    const { relayPush } = await import('../src/audio/voiceAgent.js');
    const push = relayPush(
      'Say the gist.',
      ['Replied: now'],
      [
        'Merged [the PR](https://github.com/o/r/pull/9), see https://ci.example/run/1.',
        '',
        '| Check | Result |',
        '| --- | --- |',
        '| unit | pass |',
      ].join('\n'),
    );
    expect(push).toBe('Say the gist.\n\nReplied: now\n\nMerged the PR, see.');
  });
});
