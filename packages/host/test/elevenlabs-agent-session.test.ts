// ElevenLabs Agents session unit tests. Both the REST API and the conversation
// socket are in-memory fakes — ElevenLabs is a paid API and nothing here may reach it.

import { describe, test, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import pino from 'pino';
import {
  ElevenLabsAgentSession,
  type ElevenLabsAgentDeps,
  type ElevenLabsWsCtor,
} from '../src/audio/elevenlabs-agent.js';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import {
  LOOK_BACK_TOOL_NAME,
  PASS_TO_AGENT_TOOL_NAME,
  SPOKEN_REPLY_RULE,
} from '../src/audio/voiceAgent.js';
import {
  fakeVoiceAgentLink,
  FAKE_START_CONTEXT,
  emptyToolbox,
} from './helpers/fakeVoiceAgentLink.js';
import { ElevenLabsAgentRegistry } from '../src/audio/elevenlabs-registry.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInit } from '../src/audio/session.js';
import type { AudioEvent, AudioSessionMode } from '@patch/wire/audio';
import { liveToolbox } from './helpers/liveToolbox.js';
import { FakeTimeline } from './gemini-live-session.test.js';

const logger = pino({ level: 'silent' });

class FakeWs extends EventEmitter {
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  constructor(public readonly url: string) {
    super();
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.closed = true;
  }
  pings = 0;
  ping(): void {
    this.pings += 1;
  }
  serverSend(ev: unknown): void {
    this.emit('message', JSON.stringify(ev));
  }
  ofType(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((m) => m['type'] === type);
  }
}

interface RestCall {
  method: string;
  path: string;
  key: string | null;
  body: Record<string, any> | undefined;
}

function makeInit(overrides: Partial<SessionInit> = {}): SessionInit {
  return {
    sessionId: 'sess-1',
    accountId: 'acct-1',
    surfaceId: 'surf-1',
    surfaceKind: 'mobile',
    chatId: 'chat-1',
    role: 'voice-call',
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ElevenLabsAgentDeps> = {}, failPath?: string) {
  const events: AudioEvent[] = [];
  const binary: Int16Array[] = [];
  const rest: RestCall[] = [];
  const last: { ws?: FakeWs } = {};
  const { link, passed } = fakeVoiceAgentLink();
  const onFatal = vi.fn();
  const onSessionEnded = vi.fn();
  const timeline = new FakeTimeline();
  let n = 0;
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname + u.search;
    const headers = init.headers as Record<string, string>;
    rest.push({
      method: init.method ?? 'GET',
      path,
      key: headers['xi-api-key'] ?? null,
      body: init.body ? (JSON.parse(init.body as string) as Record<string, any>) : undefined,
    });
    if (failPath && path.startsWith(failPath))
      return new Response('quota exceeded', { status: 429 });
    if (path === '/v1/convai/tools') return Response.json({ id: `tool-${++n}` });
    if (path === '/v1/convai/agents/create') return Response.json({ agent_id: 'agent-1' });
    if (path.startsWith('/v1/convai/conversation/get-signed-url'))
      return Response.json({ signed_url: 'wss://signed.example/conv?token=t' });
    return Response.json({});
  });
  const wsCtor = function (this: unknown, url: string) {
    last.ws = new FakeWs(url);
    return last.ws;
  } as unknown as ElevenLabsWsCtor;
  const deps: ElevenLabsAgentDeps = {
    logger,
    sendAudio: (ev) => events.push(ev),
    sendBinary: (pcm) => binary.push(pcm),
    link,
    toolbox: emptyToolbox(),
    instructions: DEFAULT_VOICE_INSTRUCTIONS,
    apiKey: 'e-key',
    agents: new ElevenLabsAgentRegistry(
      join(mkdtempSync(join(tmpdir(), 'el-agents-')), 'agents.json'),
      logger,
    ),
    llm: 'claude-haiku-4-5',
    wsCtor,
    fetchImpl: fetchImpl as unknown as ElevenLabsAgentDeps['fetchImpl'],
    onFatal,
    onSessionEnded,
    timeline,
    ...overrides,
  };
  return { deps, events, binary, rest, last, passed, link, onFatal, onSessionEnded, timeline };
}

const metadata = (out = 'pcm_24000', inp = 'pcm_16000') => ({
  type: 'conversation_initiation_metadata',
  conversation_initiation_metadata_event: {
    conversation_id: 'conv-1',
    agent_output_audio_format: out,
    user_input_audio_format: inp,
  },
});

async function open(session: ElevenLabsAgentSession, last: { ws?: FakeWs }): Promise<FakeWs> {
  session.onSessionStart();
  await vi.waitFor(() => expect(last.ws).toBeDefined());
  const ws = last.ws!;
  ws.emit('open');
  await vi.waitFor(() => expect(ws.ofType('conversation_initiation_client_data')).toHaveLength(1));
  ws.serverSend(metadata());
  await vi.waitFor(() => expect(session.getState()).toBe('listening'));
  return ws;
}

describe('a server changing its tools during a call', () => {
  test('says on the call bar that ElevenLabs cannot change tools mid-call, and sends nothing', async () => {
    const live = liveToolbox();
    const { deps, last, events } = makeDeps({ toolbox: live.toolbox });
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    const sentBefore = ws.sent.length;
    live.addTool();
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'audio.error',
          code: 'voice_mcp_unavailable',
          message: expect.stringMatching(/home changed its tools: ElevenLabs cannot change tools/),
        }),
      ),
    );
    expect(ws.sent.length).toBe(sentBefore);
    await session.close();
  });
});

const audioChunk = (samples: number) => ({
  type: 'audio',
  audio_event: {
    audio_base_64: Buffer.from(new Int16Array(samples).fill(1000).buffer).toString('base64'),
    event_id: 1,
  },
});
/** The end of a reply (asked for in the agent's `client_events`). */
const complete = {
  type: 'agent_response_complete',
  agent_response_complete_event: { event_id: 1 },
};
const transcript = (text: string) => ({
  type: 'user_transcript',
  user_transcription_event: { user_transcript: text },
});
const response = (text: string) => ({
  type: 'agent_response',
  agent_response_event: { agent_response: text },
});
const toolCall = (name: string, parameters: unknown, id = 'call-1') => ({
  type: 'client_tool_call',
  client_tool_call: { tool_name: name, tool_call_id: id, parameters },
});

describe('ElevenLabsAgentSession — provisioning', () => {
  test('creates the voice agent tools and an agent on the chosen LLM, then dials the signed URL', async () => {
    const { deps, rest, last } = makeDeps({ instructions: 'Be this chat.' });
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    expect(rest.every((r) => r.key === 'e-key')).toBe(true);
    const tools = rest.filter((r) => r.path === '/v1/convai/tools');
    expect(tools.map((t) => t.body!['tool_config'].name)).toEqual([
      PASS_TO_AGENT_TOOL_NAME,
      'check_status',
      LOOK_BACK_TOOL_NAME,
      'find_chats',
      'list_open_chats',
      'chat_status',
      'send_to_chat',
      'end_call',
      'switch_chat',
    ]);
    expect(tools[0]!.body!['tool_config'].type).toBe('client');
    expect(tools[0]!.body!['tool_config'].expects_response).toBe(true);
    const agent = rest.find((r) => r.path === '/v1/convai/agents/create')!.body!;
    expect(agent['conversation_config'].agent.prompt.llm).toBe('claude-haiku-4-5');
    expect(agent['conversation_config'].agent.prompt.tool_ids).toEqual([
      'tool-1',
      'tool-2',
      'tool-3',
      'tool-4',
      'tool-5',
      'tool-6',
      'tool-7',
      'tool-8',
      'tool-9',
    ]);
    // The agent keeps the user's instructions; the chat as it stands goes in per call.
    expect(agent['conversation_config'].agent.prompt.prompt).toBe(
      `Be this chat.\n\n${SPOKEN_REPLY_RULE}`,
    );
    expect(
      ws.ofType('conversation_initiation_client_data')[0]!['conversation_config_override'],
    ).toEqual({
      agent: {
        prompt: { prompt: `Be this chat.\n\n${FAKE_START_CONTEXT}\n\n${SPOKEN_REPLY_RULE}` },
      },
    });
    expect(
      agent['platform_settings'].overrides.conversation_config_override.agent.prompt.prompt,
    ).toBe(true);
    expect(agent['conversation_config'].agent.first_message).toBe('');
    // ElevenLabs Agents has no context setting (spec/07 § Call cost): nothing is sent to bound it.
    expect(JSON.stringify(agent)).not.toMatch(/truncat|compress|context_window|retention/i);
    expect(agent['conversation_config'].conversation.max_duration_seconds).toBe(3600);
    // The end of a reply is only sent when asked for, and naming events replaces
    // the default set, so every event the session handles is named.
    expect(agent['conversation_config'].conversation.client_events).toEqual([
      'conversation_initiation_metadata',
      'ping',
      'audio',
      'interruption',
      'user_transcript',
      'agent_response',
      'agent_response_correction',
      'agent_response_complete',
      'client_tool_call',
      'vad_score',
    ]);
    expect(agent['conversation_config'].asr.user_input_audio_format).toBe('pcm_16000');
    expect(agent['conversation_config'].tts.agent_output_audio_format).toBe('pcm_24000');
    expect(rest.some((r) => r.path.includes('get-signed-url?agent_id=agent-1'))).toBe(true);
    expect(ws.url).toBe('wss://signed.example/conv?token=t');
  });

  test('handoff never registers no pass-to-agent or status tool', async () => {
    const { deps, rest, last } = makeDeps({ handoff: 'never' });
    await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    expect(
      rest.filter((r) => r.path === '/v1/convai/tools').map((t) => t.body!['tool_config'].name),
    ).toEqual([
      LOOK_BACK_TOOL_NAME,
      'find_chats',
      'list_open_chats',
      'chat_status',
      'send_to_chat',
      'end_call',
      'switch_chat',
    ]);
  });

  test('close deletes nothing: the agent and the conversation stay in ElevenLabs', async () => {
    const { deps, rest, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    await session.close();
    expect(ws.closed).toBe(true);
    expect(rest.filter((r) => r.method === 'DELETE')).toEqual([]);
  });

  test('a second call reuses the agent: no agent or tool is created', async () => {
    const { deps, rest, last } = makeDeps();
    await (async () => {
      const first = new ElevenLabsAgentSession(makeInit(), deps);
      await open(first, last);
      await first.close();
    })();
    const made = rest.length;
    last.ws = undefined;
    const second = new ElevenLabsAgentSession(makeInit({ sessionId: 'sess-2' }), deps);
    await open(second, last);
    expect(rest.slice(made).map((r) => r.path.split('?')[0])).toEqual([
      '/v1/convai/conversation/get-signed-url',
    ]);
    await second.close();
  });

  test('a changed setting updates the same agent and swaps its tools', async () => {
    const { deps, rest, last } = makeDeps();
    const first = new ElevenLabsAgentSession(makeInit(), deps);
    await open(first, last);
    await first.close();
    const made = rest.length;
    last.ws = undefined;
    const second = new ElevenLabsAgentSession(makeInit({ sessionId: 'sess-2' }), {
      ...deps,
      llm: 'claude-sonnet-4-5',
    });
    await open(second, last);
    const after = rest.slice(made);
    const patch = after.find((r) => r.method === 'PATCH')!;
    expect(patch.path).toBe('/v1/convai/agents/agent-1');
    expect(patch.body!['conversation_config'].agent.prompt.llm).toBe('claude-sonnet-4-5');
    expect(after.some((r) => r.path === '/v1/convai/agents/create')).toBe(false);
    expect(after.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual(
      Array.from({ length: 9 }, (_, i) => `/v1/convai/tools/tool-${i + 1}?force=true`),
    );
    await second.close();
  });

  test('an agent deleted in ElevenLabs fails the call loudly and is not recreated', async () => {
    const { deps, events, onFatal, rest } = makeDeps();
    const fetchImpl = deps.fetchImpl!;
    deps.fetchImpl = async (url, init) =>
      url.includes('get-signed-url') && rest.some((r) => r.path === '/v1/convai/agents/create')
        ? new Response('not found', { status: 404 })
        : fetchImpl(url, init);
    // First call creates the agent (its signed URL succeeds); then it disappears.
    const probe = makeDeps();
    deps.agents = probe.deps.agents;
    await probe.deps.agents.ensure(
      { apiKey: 'k', fetchImpl: probe.deps.fetchImpl! },
      { key: 'voice', name: 'x', settings: 1, tools: [], conversationConfig: () => ({}) },
    );
    new ElevenLabsAgentSession(makeInit(), {
      ...deps,
      fetchImpl: async (url, init) =>
        url.includes('get-signed-url')
          ? new Response('gone', { status: 404 })
          : fetchImpl(url, init),
    }).onSessionStart();
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled());
    const err = events.find((e) => e.type === 'audio.error') as { message: string };
    expect(err.message).toMatch(/permanent ElevenLabs agent .* is missing/);
    expect(rest.filter((r) => r.path === '/v1/convai/agents/create')).toHaveLength(0);
  });

  test('hitting the max call duration carries the call on in a new session, with no error', async () => {
    const { deps, events, onFatal, onSessionEnded, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.emit('close', 1000, Buffer.from('Max call duration exceeded'));
    expect(onSessionEnded).toHaveBeenCalledTimes(1);
    expect(onSessionEnded.mock.calls[0]![0]).toMatchObject({ chatId: 'chat-1', openHandoffs: 0 });
    expect(onFatal).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === 'audio.error')).toBe(false);
  });

  test('any other close is still a failure, never taken for the limit', async () => {
    const { deps, onFatal, onSessionEnded, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.emit('close', 1003, Buffer.from('internal'));
    expect(onSessionEnded).not.toHaveBeenCalled();
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  test('a rejected provisioning call is fatal and reported — no fallback', async () => {
    const { deps, events, onFatal, last } = makeDeps({}, '/v1/convai/agents/create');
    new ElevenLabsAgentSession(makeInit(), deps).onSessionStart();
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled());
    expect(last.ws).toBeUndefined();
    const err = events.find((e) => e.type === 'audio.error') as { code: string; message: string };
    expect(err.code).toBe('elevenlabs_unavailable');
    expect(err.message).toContain('HTTP 429');
  });

  test('a conversation in the wrong audio format is fatal', async () => {
    const { deps, events, onFatal, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    session.onSessionStart();
    await vi.waitFor(() => expect(last.ws).toBeDefined());
    last.ws!.emit('open');
    await vi.waitFor(() =>
      expect(last.ws!.ofType('conversation_initiation_client_data')).toHaveLength(1),
    );
    last.ws!.serverSend(metadata('pcm_16000'));
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled());
    expect((events.find((e) => e.type === 'audio.error') as { message: string }).message).toContain(
      'expected pcm_16000 / pcm_24000',
    );
  });

  test('an agent that never initiates fails the call, naming the stalled stage', async () => {
    const { deps, events, onFatal, last } = makeDeps({ setupTimeoutMs: 1500 });
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    session.onSessionStart();
    await vi.waitFor(() => expect(last.ws).toBeDefined());
    last.ws!.emit('open');
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled(), { timeout: 4000 });
    const err = events.find((e) => e.type === 'audio.error') as { message: string };
    expect(err.message).toContain('did not start within');
    expect(err.message).toContain('waiting for the agent to initiate');
  });
});

describe('ElevenLabsAgentSession — conversation', () => {
  test('mic frames queue until the conversation opens, then go as base64 user_audio_chunk', async () => {
    const { deps, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    session.onSessionStart();
    await session.onMicFrame(Int16Array.from([1, 2, 3, 4]));
    await vi.waitFor(() => expect(last.ws).toBeDefined());
    last.ws!.emit('open');
    await vi.waitFor(() =>
      expect(last.ws!.ofType('conversation_initiation_client_data')).toHaveLength(1),
    );
    last.ws!.serverSend(metadata());
    await vi.waitFor(() => expect(session.getState()).toBe('listening'));
    await session.onMicFrame(Int16Array.from([5, 6]));
    const chunks = last.ws!.sent.filter((m) => 'user_audio_chunk' in m);
    expect(chunks).toHaveLength(2);
    expect(Buffer.from(chunks[0]!['user_audio_chunk'] as string, 'base64').byteLength).toBe(8);
  });

  test('a turn: words → chat, reply text → chat, audio → surface, tts_end on the final chunk', async () => {
    const { deps, events, binary, timeline, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('what time is it'));
    ws.serverSend(response('Ten past two.'));
    ws.serverSend(audioChunk(480));
    expect(session.getState()).toBe('speaking');
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    expect(binary.map((b) => b.length)).toEqual([480, 480]);
    expect(events.filter((e) => e.type === 'audio.tts_end')).toHaveLength(1);
    expect(session.getState()).toBe('listening');
    // Written once it has played out.
    await vi.waitFor(() => expect(timeline.log.at(-1)).toMatch(/^reply:/));
    expect(timeline.log).toEqual([
      'user:chat-1:what time is it',
      'begin:chat-1',
      'delta:Ten past two.',
      'reply:chat-1:Ten past two.',
    ]);
    expect(events).toContainEqual({
      type: 'audio.transcript_final',
      sessionId: 'sess-1',
      text: 'what time is it',
    });
  });

  test('the user starting to speak reads as transcribing, and as listening again once quiet without words', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { deps, events, last } = makeDeps();
      const session = new ElevenLabsAgentSession(makeInit(), deps);
      const ws = await open(session, last);
      const vad = (score: number) => ({ type: 'vad_score', vad_score_event: { vad_score: score } });
      ws.serverSend(vad(0.1));
      expect(session.getState()).toBe('listening');
      ws.serverSend(vad(0.9));
      expect(session.getState()).toBe('transcribing');
      ws.serverSend(vad(0.1));
      vi.advanceTimersByTime(1000);
      ws.serverSend(vad(0.1));
      expect(session.getState()).toBe('transcribing');
      vi.advanceTimersByTime(600);
      ws.serverSend(vad(0.1));
      expect(session.getState()).toBe('listening');
      // Words that come are the turn.
      ws.serverSend(vad(0.9));
      ws.serverSend(transcript('what time is it'));
      expect(session.getState()).toBe('thinking');
      const states = events.flatMap((e) => (e.type === 'audio.state' ? [e.state] : []));
      expect(states.slice(-4)).toEqual(['transcribing', 'listening', 'transcribing', 'thinking']);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a reply stays open until agent_response_complete, whatever the text and gaps', async () => {
    const { deps, events, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('tell me a story'));
    ws.serverSend(audioChunk(480));
    ws.serverSend(response('Once upon a time.'));
    await new Promise((r) => setTimeout(r, 100));
    ws.serverSend(audioChunk(480));
    await new Promise((r) => setTimeout(r, 50));
    expect(events.filter((e) => e.type === 'audio.tts_end')).toHaveLength(0);
    expect(session.getState()).toBe('speaking');
    ws.serverSend(complete);
    await vi.waitFor(() =>
      expect(events.filter((e) => e.type === 'audio.tts_end')).toEqual([
        { type: 'audio.tts_end', sessionId: 'sess-1' },
      ]),
    );
    expect(session.getState()).toBe('listening');
  });

  test('agent_response_complete ends the reply at once', async () => {
    const { deps, events, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('hi'));
    ws.serverSend(audioChunk(480));
    ws.serverSend({
      type: 'agent_response_complete',
      agent_response_complete_event: { event_id: 1 },
    });
    expect(events.filter((e) => e.type === 'audio.tts_end')).toHaveLength(1);
    expect(session.getState()).toBe('listening');
  });

  test('expressive audio tags are kept out of the chat', async () => {
    const { deps, timeline, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('say banana'));
    ws.serverSend(response('[happy] Banana! [laughs]'));
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    await vi.waitFor(() => expect(timeline.log).toContain('reply:chat-1:Banana!'));
  });

  test('a ping is answered with a pong carrying its event id', async () => {
    const { deps, last } = makeDeps();
    const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    ws.serverSend({ type: 'ping', ping_event: { event_id: 7, ping_ms: 0 } });
    expect(ws.ofType('pong')).toEqual([{ type: 'pong', event_id: 7 }]);
  });

  test('an interruption mid-reply stops the surface as a barge-in', async () => {
    const { deps, events, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('hello'));
    ws.serverSend(audioChunk(480));
    ws.serverSend({ type: 'interruption', interruption_event: { event_id: 2 } });
    expect(events.some((e) => e.type === 'audio.barge_in')).toBe(true);
    expect(events).toContainEqual({ type: 'audio.tts_end', sessionId: 'sess-1', bargedIn: true });
    expect(session.getState()).toBe('transcribing'); // the user is speaking over it
  });

  test("an interruption puts ElevenLabs' own account of what was heard in the chat, marked as cut", async () => {
    const { deps, timeline, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('tell me a story'));
    ws.serverSend(response('Once upon a time there was a very long story indeed.'));
    ws.serverSend(audioChunk(48_000));
    ws.serverSend({ type: 'interruption', interruption_event: { event_id: 2 } });
    // Nothing is guessed from the audio: the message waits for the provider.
    expect(timeline.log.some((l) => l.includes('…'))).toBe(false);
    ws.serverSend({
      type: 'agent_response_correction',
      agent_response_correction_event: {
        original_agent_response: 'Once upon a time there was a very long story indeed.',
        corrected_agent_response: 'Once upon a time',
      },
    });
    expect(timeline.log.filter((l) => l.startsWith('reply:')).at(-1)).toBe(
      'reply:chat-1:Once upon a time…',
    );
  });

  test('chunks of a reply keep the provider paragraph breaks', async () => {
    const { deps, timeline, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('hi'));
    ws.serverSend(response('First paragraph.\n\n'));
    ws.serverSend(response('Second paragraph.'));
    ws.serverSend(response('Same one.'));
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    await vi.waitFor(() =>
      expect(timeline.log).toContain(
        'reply:chat-1:First paragraph.\n\nSecond paragraph. Same one.',
      ),
    );
  });

  test('pass_to_agent answers "received" at once', async () => {
    const { deps, passed, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(toolCall(PASS_TO_AGENT_TOOL_NAME, { request: 'trains to Bath' }));
    await vi.waitFor(() => expect(ws.ofType('client_tool_result')).toHaveLength(1));
    expect(passed).toEqual([{ sessionId: 'sess-1', chatId: 'chat-1', request: 'trains to Bath' }]);
    expect(ws.ofType('client_tool_result')[0]).toEqual({
      type: 'client_tool_result',
      tool_call_id: 'call-1',
      result: 'received',
      is_error: false,
    });
    expect(session.engineCosting().backend).toBe('elevenlabs');
  });

  test("the agent's answer is pushed as a user_message once the agent is quiet", async () => {
    const { deps, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('trains please'));
    ws.serverSend(response('Passing it on.'));
    ws.serverSend(audioChunk(480));
    session.pushMessage("Answer from the chat's agent: 14:05", { handoffSettled: true });
    expect(ws.ofType('user_message')).toHaveLength(0);
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    expect(ws.ofType('user_message')).toEqual([
      { type: 'user_message', text: "Answer from the chat's agent: 14:05" },
    ]);
  });

  test('a request that could not be passed on is said to the agent and on the call bar', async () => {
    const { link } = fakeVoiceAgentLink({
      passToAgent: () => {
        throw new Error('chat is gone');
      },
    });
    const { deps, events, last } = makeDeps({ link });
    const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    ws.serverSend(toolCall(PASS_TO_AGENT_TOOL_NAME, { request: 'x' }));
    await vi.waitFor(() => expect(ws.ofType('client_tool_result')).toHaveLength(1));
    expect(String(ws.ofType('client_tool_result')[0]!['result'])).toContain(
      'Not passed on: chat is gone',
    );
    expect(events.some((e) => e.type === 'audio.error' && /chat is gone/.test(e.message))).toBe(
      true,
    );
  });

  test('look_back answers at once from the host', async () => {
    const { deps, last } = makeDeps();
    const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    ws.serverSend(toolCall(LOOK_BACK_TOOL_NAME, { query: 'dentist' }, 'call-9'));
    await vi.waitFor(() => expect(ws.ofType('client_tool_result')).toHaveLength(1));
    expect(ws.ofType('client_tool_result')[0]).toEqual({
      type: 'client_tool_result',
      tool_call_id: 'call-9',
      result: 'found in chat-1: dentist on Tuesday',
      is_error: false,
    });
  });

  test('an unknown tool is answered as an error and reported', async () => {
    const { deps, events, last } = makeDeps();
    const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    ws.serverSend(toolCall('mystery', {}));
    expect(ws.ofType('client_tool_result')[0]).toMatchObject({ is_error: true });
    expect(events.some((e) => e.type === 'audio.error')).toBe(true);
  });

  test('noise ("...") is not a turn, a bubble, or answered', async () => {
    const { deps, events, last } = makeDeps();
    const timeline = deps.timeline as unknown as FakeTimeline;
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('...'));
    ws.serverSend(response("I'm still here..."));
    ws.serverSend(audioChunk(240));
    expect(session.stats().turns).toBe(0);
    expect(timeline.log).toEqual([]);
    expect(events.some((e) => e.type === 'audio.transcript_final')).toBe(false);
    expect(events.some((e) => e.type === 'audio.tts_chunk')).toBe(false);
    ws.serverSend(transcript('hello there'));
    expect(session.stats().turns).toBe(1);
  });

  test('the provider closing the socket is fatal', async () => {
    const { deps, events, onFatal, last } = makeDeps();
    const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    ws.emit('close', 1003, Buffer.from('boom'));
    expect(onFatal).toHaveBeenCalledOnce();
    expect((events.find((e) => e.type === 'audio.error') as { message: string }).message).toContain(
      '1003: boom',
    );
  });

  test('speak is refused loudly', async () => {
    const { deps, events, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    await open(session, last);
    await session.speak();
    expect(events.some((e) => e.type === 'audio.error')).toBe(true);
  });
});

describe('ElevenLabsAgentSession — hands-free address gating', () => {
  const handsFree = (): Partial<SessionInit> => ({ mode: 'hands-free' as AudioSessionMode });

  test('an unaddressed transcript is heard-not-sent and the agent’s reply to it is dropped', async () => {
    const { deps, events, binary, timeline, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(handsFree()), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('pass me the salt'));
    ws.serverSend(response('Sure, here you go'));
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    expect(events).toContainEqual({
      type: 'audio.transcript_final',
      sessionId: 'sess-1',
      text: 'pass me the salt',
      addressed: false,
    });
    expect(binary).toHaveLength(0);
    expect(timeline.log).toEqual([]);
    expect(session.stats().turns).toBe(0);
  });

  test('an addressed transcript is a turn and its reply plays; suppression ends with the next turn', async () => {
    const { deps, binary, timeline, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(handsFree()), deps);
    const ws = await open(session, last);
    ws.serverSend(transcript('pass me the salt'));
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    expect(binary).toHaveLength(0);
    ws.serverSend(transcript('Patch what time is it'));
    ws.serverSend(response('Two.'));
    ws.serverSend(audioChunk(480));
    ws.serverSend(complete);
    expect(binary).toHaveLength(1);
    expect(timeline.log[0]).toBe('user:chat-1:Patch what time is it');
    expect(session.stats().turns).toBe(1);
  });

  test('in a call everything is addressed', async () => {
    const { deps, events, last } = makeDeps();
    const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
    ws.serverSend(transcript('pass me the salt'));
    const f = events.find((e) => e.type === 'audio.transcript_final') as Record<string, unknown>;
    expect(f['addressed']).toBeUndefined();
  });
});

describe('ElevenLabsAgentSession — out of credits', () => {
  const limitEvent = {
    type: 'audio.error',
    code: 'voice_provider_limit',
    message: 'ElevenLabs is out of credits. Switch provider in Settings → Voice calls.',
    provider: 'elevenlabs',
    sessionId: 'sess-1',
  };

  test('code 3000 while connecting ends the call saying the account is out of credits', async () => {
    const { deps, events, onFatal, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    session.onSessionStart();
    await vi.waitFor(() => expect(last.ws).toBeDefined());
    last.ws!.emit('open');
    await vi.waitFor(() =>
      expect(last.ws!.ofType('conversation_initiation_client_data')).toHaveLength(1),
    );
    last.ws!.emit(
      'close',
      3000,
      Buffer.from('The AI agent you are trying to reach is not available.'),
    );
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalledTimes(1));
    expect(events.filter((e) => e.type === 'audio.error')).toEqual([limitEvent]);
    expect(onFatal).toHaveBeenCalledWith(limitEvent.message);
  });

  test('code 3000 mid-call says the same', async () => {
    const { deps, events, onFatal, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.emit('close', 3000, Buffer.from('not available'));
    expect(events.filter((e) => e.type === 'audio.error')).toEqual([limitEvent]);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  test('a quota_exceeded answer to provisioning the agent says the same', async () => {
    const { deps, events, onFatal } = makeDeps({
      fetchImpl: (async () =>
        new Response('{"detail":{"status":"quota_exceeded"}}', {
          status: 401,
        })) as unknown as ElevenLabsAgentDeps['fetchImpl'],
    });
    new ElevenLabsAgentSession(makeInit(), deps).onSessionStart();
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled());
    expect(events.filter((e) => e.type === 'audio.error')).toEqual([limitEvent]);
  });

  test('an error frame naming quota_exceeded says the same', async () => {
    const { deps, events, onFatal, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    const ws = await open(session, last);
    ws.serverSend({ type: 'error', error: { message: 'quota_exceeded' } });
    expect(events.filter((e) => e.type === 'audio.error')).toEqual([limitEvent]);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });
});

describe('a call nobody is speaking into', () => {
  test('pings the socket every beat for 10 minutes without sending any audio', async () => {
    const { deps, last } = makeDeps();
    const session = new ElevenLabsAgentSession(makeInit(), deps);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const ws = await open(session, last);
    try {
      const sent = ws.sent.length;
      const before = ws.pings;
      vi.advanceTimersByTime(600_000);
      expect(ws.pings - before).toBe(20);
      expect(ws.sent.length).toBe(sent);
      await session.close();
      const after = ws.pings;
      vi.advanceTimersByTime(600_000);
      expect(ws.pings).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a dropped transport (1006, 1011) carries the call on; a refusal ends it', async () => {
    for (const [code, ended] of [
      [1006, true],
      [1011, true],
      [1003, false],
    ] as const) {
      const { deps, last, onFatal, onSessionEnded } = makeDeps();
      const ws = await open(new ElevenLabsAgentSession(makeInit(), deps), last);
      ws.emit('close', code, Buffer.from(''));
      expect(onSessionEnded).toHaveBeenCalledTimes(ended ? 1 : 0);
      expect(onFatal).toHaveBeenCalledTimes(ended ? 0 : 1);
    }
  });
});
