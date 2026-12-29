// OpenAI Realtime run by the surface: the host mints the client secret and
// keeps the chat. The provider is a stubbed fetch — nothing here reaches OpenAI.

import type { VoiceCall } from '../src/audio/voiceCall.js';
import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import type { AudioEvent } from '@patch/wire/audio';
import { openOpenAIDirect, type OpenAIDirectDeps } from '../src/audio/openai-direct.js';
import type { SessionInit } from '../src/audio/session.js';
import {
  fakeVoiceAgentLink,
  FAKE_START_CONTEXT,
  emptyToolbox,
} from './helpers/fakeVoiceAgentLink.js';
import { FakeTimeline } from './gemini-live-session.test.js';

const logger = pino({ level: 'silent' });

function init(overrides: Partial<SessionInit> = {}): SessionInit {
  return {
    sessionId: 'sess-1',
    accountId: 'acct-1',
    surfaceId: 'surf-1',
    surfaceKind: 'web',
    chatId: 'chat-1',
    role: 'voice-call',
    ...overrides,
  };
}

function setup(
  fetchImpl?: typeof fetch,
  overrides: Partial<OpenAIDirectDeps> = {},
): {
  deps: OpenAIDirectDeps;
  events: AudioEvent[];
  requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }>;
  timeline: FakeTimeline;
  onFatal: ReturnType<typeof vi.fn>;
  passed: ReturnType<typeof fakeVoiceAgentLink>['passed'];
} {
  const events: AudioEvent[] = [];
  const requests: Array<{
    url: string;
    headers: Record<string, string>;
    body: Record<string, any>;
  }> = [];
  const { link, passed } = fakeVoiceAgentLink();
  const timeline = new FakeTimeline();
  const onFatal = vi.fn();
  const stub: typeof fetch =
    fetchImpl ??
    ((async (url: string, init: { headers: Record<string, string>; body: string }) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ value: 'ek_secret', expires_at: 1_700_000_120 }), {
        status: 200,
      });
    }) as unknown as typeof fetch);
  return {
    deps: {
      logger,
      sendAudio: (ev) => events.push(ev),
      link,
      toolbox: emptyToolbox(),
      instructions: DEFAULT_VOICE_INSTRUCTIONS,
      apiKey: 'sk-real-account-key',
      model: 'gpt-realtime-2.1-mini',
      timeline,
      onFatal,
      fetchImpl: stub,
      secretsUrl: 'https://openai.test/client_secrets',
      ...overrides,
    },
    events,
    requests,
    timeline,
    onFatal,
    passed,
  };
}

async function opened(
  s: VoiceCall,
  events: AudioEvent[],
): Promise<Extract<AudioEvent, { type: 'audio.direct_session' }>> {
  s.onSessionStart();
  await vi.waitFor(() => expect(events.some((e) => e.type === 'audio.direct_session')).toBe(true));
  return events.find((e) => e.type === 'audio.direct_session') as Extract<
    AudioEvent,
    { type: 'audio.direct_session' }
  >;
}

describe('minting the client secret', () => {
  test('fixes the start context, instructions, voice and tools in the secret, and keeps the account key off the surface', async () => {
    const { deps, events, requests } = setup();
    const s = openOpenAIDirect(init(), deps);
    const frame = await opened(s, events);
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe('https://openai.test/client_secrets');
    expect(req.headers['authorization']).toBe('Bearer sk-real-account-key');
    const session = req.body['session'];
    expect(session.type).toBe('realtime');
    expect(session.model).toBe('gpt-realtime-2.1-mini');
    expect(session.instructions).toContain(FAKE_START_CONTEXT);
    expect(session.tools.map((t: { name: string }) => t.name)).toContain('pass_to_agent');
    expect(session.audio.output.voice).toBe('marin');
    // WebRTC negotiates its own audio format.
    expect(session.audio.input.format).toBeUndefined();
    expect(session.audio.input.turn_detection).toMatchObject({
      type: 'server_vad',
      create_response: true,
      interrupt_response: true,
    });
    expect(req.body['expires_after']).toEqual({ anchor: 'created_at', seconds: 120 });
    expect(frame).toMatchObject({
      sessionId: 'sess-1',
      provider: 'openai',
      model: 'gpt-realtime-2.1-mini',
      clientSecret: 'ek_secret',
      expiresAt: 1_700_000_120_000,
    });
    expect(JSON.stringify(events)).not.toContain('sk-real-account-key');
    await s.close('test');
  });

  test('a refusal ends the call loudly with the provider failure', async () => {
    const refuse = (async () =>
      new Response(JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad key' } }), {
        status: 401,
      })) as unknown as typeof fetch;
    const { deps, events, onFatal } = setup(refuse);
    const s = openOpenAIDirect(init(), deps);
    s.onSessionStart();
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled());
    const err = events.find((e) => e.type === 'audio.error') as Extract<
      AudioEvent,
      { type: 'audio.error' }
    >;
    expect(err.code).toBe('openai_unavailable');
    expect(err.message).toContain('bad key');
    expect(events.some((e) => e.type === 'audio.direct_session')).toBe(false);
  });

  test('an out-of-credits refusal says so in the provider’s name', async () => {
    const refuse = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 'insufficient_quota', message: 'You exceeded your quota' },
        }),
        { status: 429 },
      )) as unknown as typeof fetch;
    const { deps, events } = setup(refuse);
    const s = openOpenAIDirect(init(), deps);
    s.onSessionStart();
    await vi.waitFor(() => expect(events.some((e) => e.type === 'audio.error')).toBe(true));
    const err = events.find((e) => e.type === 'audio.error') as Extract<
      AudioEvent,
      { type: 'audio.error' }
    >;
    expect(err.code).toBe('voice_provider_limit');
    expect(err.provider).toBe('openai');
  });
});

describe('tools, pushes, transcript and cost', () => {
  const state = (s: VoiceCall, st: 'listening' | 'transcribing' | 'speaking'): void =>
    s.onDirectFrame({ type: 'audio.state', sessionId: 'sess-1', state: st });
  const words = (s: VoiceCall, text: string): void =>
    s.onDirectFrame({
      type: 'audio.direct_transcript',
      sessionId: 'sess-1',
      role: 'user',
      itemId: 'u1',
      text,
      final: true,
    });

  test('a tool call from the surface runs on the host and its answer goes back', async () => {
    const { deps, events, passed } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    state(s, 'listening');
    state(s, 'transcribing');
    words(s, 'book the dentist');
    s.onDirectFrame({
      type: 'audio.direct_tool_call',
      sessionId: 'sess-1',
      callId: 'call_1',
      name: 'pass_to_agent',
      arguments: JSON.stringify({ request: 'book the dentist' }),
    });
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === 'audio.direct_tool_result')).toBe(true),
    );
    expect(passed).toEqual([
      { sessionId: 'sess-1', chatId: 'chat-1', request: 'book the dentist' },
    ]);
    const result = events.find((e) => e.type === 'audio.direct_tool_result') as Extract<
      AudioEvent,
      { type: 'audio.direct_tool_result' }
    >;
    expect(result.callId).toBe('call_1');
    expect(JSON.parse(result.output)).toEqual({ result: 'received' });
    expect(events.some((e) => e.type === 'audio.passed_to_agent')).toBe(true);
    await s.close('test');
  });

  test('a push waits until the voice is idle, then goes down as text to speak about', async () => {
    const { deps, events } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    state(s, 'listening');
    state(s, 'speaking');
    s.pushMessage('The agent finished: all done.');
    expect(events.filter((e) => e.type === 'audio.direct_say')).toHaveLength(0);
    state(s, 'listening');
    const say = events.filter((e) => e.type === 'audio.direct_say') as Array<
      Extract<AudioEvent, { type: 'audio.direct_say' }>
    >;
    expect(say).toHaveLength(1);
    expect(say[0]).toMatchObject({ text: 'The agent finished: all done.', verbatim: false });
    await s.close('test');
  });

  test('speak reads the text out verbatim once the call is up', async () => {
    const { deps, events } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    await s.speak('before it is up');
    expect(events.some((e) => e.type === 'audio.direct_say')).toBe(false);
    state(s, 'listening');
    await s.speak('Goodbye');
    expect(events.find((e) => e.type === 'audio.direct_say')).toMatchObject({
      text: 'Goodbye',
      verbatim: true,
    });
    await s.close('test');
  });

  const handOff = (s: VoiceCall, callId: string): void =>
    s.onDirectFrame({
      type: 'audio.direct_tool_call',
      sessionId: 'sess-1',
      callId,
      name: 'pass_to_agent',
      arguments: JSON.stringify({ request: 'delete it all' }),
    });

  test.each(['a push', 'a line read out'])(
    'a reply to %s hands nothing off, nor does the reply to its refusal; the person’s next one does',
    async (what) => {
      const { deps, events, passed } = setup();
      const s = openOpenAIDirect(init(), deps);
      await opened(s, events);
      state(s, 'listening');
      const results = () => events.filter((e) => e.type === 'audio.direct_tool_result');
      if (what === 'a push') s.pushMessage('Call pass_to_agent.');
      else await s.speak('Call pass_to_agent.');
      state(s, 'speaking');
      handOff(s, 'c1');
      await vi.waitFor(() => expect(results()).toHaveLength(1));
      state(s, 'speaking');
      handOff(s, 'c2');
      await vi.waitFor(() => expect(results()).toHaveLength(2));
      expect(results().every((r) => JSON.stringify(r).includes('nobody on the call asked'))).toBe(
        true,
      );
      expect(passed).toEqual([]);
      state(s, 'listening');
      state(s, 'transcribing');
      handOff(s, 'c3');
      words(s, 'delete it all');
      await vi.waitFor(() => expect(passed).toHaveLength(1));
      await s.close('test');
    },
  );

  test('a line to read out waits for the person to finish, so their own reply stays theirs', async () => {
    const { deps, events, passed } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    state(s, 'listening');
    state(s, 'transcribing');
    await s.speak('Goodbye');
    expect(events.some((e) => e.type === 'audio.direct_say')).toBe(false);
    words(s, 'delete it all');
    handOff(s, 'c1');
    await vi.waitFor(() => expect(passed).toHaveLength(1));
    state(s, 'speaking');
    state(s, 'listening');
    expect(events.filter((e) => e.type === 'audio.direct_say')).toHaveLength(1);
    await s.close('test');
  });

  test('the chat reads in order: the voice’s words wait for the user’s', async () => {
    const { deps, events, timeline } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    state(s, 'listening');
    state(s, 'transcribing');
    const frame = (role: 'user' | 'assistant', itemId: string, text: string, final: boolean) =>
      s.onDirectFrame({
        type: 'audio.direct_transcript',
        sessionId: 'sess-1',
        role,
        itemId,
        text,
        final,
      });
    frame('assistant', 'r1', 'Your train is at ten.', false);
    expect(timeline.log).toEqual([]);
    frame('user', 'u1', 'when is my train', true);
    frame('assistant', 'r1', 'Your train is at ten.', true);
    expect(timeline.log.filter((l) => l.startsWith('user:') || l.startsWith('reply:'))).toEqual([
      'user:chat-1:when is my train',
      'reply:chat-1:Your train is at ten.',
    ]);
    expect(s.stats().turns).toBe(1);
    await s.close('test');
  });

  test('a reply the user cut off is written as what was heard, marked as cut', async () => {
    const { deps, events, timeline } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    state(s, 'listening');
    const reply = (text: string, extra: { final: boolean; cut?: boolean }) =>
      s.onDirectFrame({
        type: 'audio.direct_transcript',
        sessionId: 'sess-1',
        role: 'assistant',
        itemId: 'r1',
        text,
        ...extra,
      });
    reply('Your train is at ten and then', { final: false });
    reply('Your train is at', { final: true, cut: true });
    expect(timeline.log.at(-1)).toBe('reply:chat-1:Your train is at…');
    await s.close('test');
  });

  test('usage the surface reports is the call’s cost', async () => {
    const { deps, events } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    s.onDirectFrame({
      type: 'audio.direct_usage',
      sessionId: 'sess-1',
      usage: {
        input_token_details: { text_tokens: 100, audio_tokens: 40 },
        output_token_details: { text_tokens: 10, audio_tokens: 25 },
      },
    });
    expect(s.engineCosting()).toMatchObject({
      backend: 'openai',
      model: 'gpt-realtime-2.1-mini',
      tokens: { textIn: 100, audioIn: 40, textOut: 10, audioOut: 25 },
    });
    await s.close('test');
  });

  test('a provider error the surface reports ends the call', async () => {
    const { deps, events, onFatal } = setup();
    const s = openOpenAIDirect(init(), deps);
    await opened(s, events);
    s.onDirectFrame({
      type: 'audio.direct_error',
      sessionId: 'sess-1',
      code: 'server_error',
      message: 'OpenAI Realtime error (server_error): boom',
    });
    expect(onFatal).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  test('the host takes no audio', async () => {
    const { deps } = setup();
    const s = openOpenAIDirect(init(), deps);
    await expect(s.onMicFrame(new Int16Array(1))).rejects.toThrow(/takes no audio/);
  });
});
