// A call the surface runs with OpenAI itself (lib/openaiDirect.ts), against a
// fake peer connection and data channel: what the page sends OpenAI, what it
// reports to the host, and what it does with the host's answers.

import { describe, expect, test, vi } from 'vitest';
import type { AudioDirectSessionEvent } from '@patch/wire/audio';
import { openDirectOpenAI, type DirectOpenAIOpts } from '../lib/openaiDirect.js';

class FakeChannel {
  readyState = 'connecting';
  sent: Array<Record<string, any>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.readyState = 'closed';
  }
  open(): void {
    this.readyState = 'open';
    this.onopen?.();
  }
  server(ev: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(ev) });
  }
  ofType(type: string): Array<Record<string, any>> {
    return this.sent.filter((e) => e['type'] === type);
  }
}

class FakePeer {
  static last: FakePeer;
  channel = new FakeChannel();
  tracks: unknown[] = [];
  closed = false;
  remote?: { type: string; sdp: string };
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState = 'new';
  constructor() {
    FakePeer.last = this;
  }
  addTrack(t: unknown): void {
    this.tracks.push(t);
  }
  createDataChannel(label: string): FakeChannel {
    expect(label).toBe('oai-events');
    return this.channel;
  }
  async createOffer(): Promise<{ type: string; sdp: string }> {
    return { type: 'offer', sdp: 'v=0 offer' };
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(d: { type: string; sdp: string }): Promise<void> {
    this.remote = d;
  }
  close(): void {
    this.closed = true;
  }
}

const secret: AudioDirectSessionEvent = {
  type: 'audio.direct_session',
  sessionId: 's1',
  provider: 'openai',
  model: 'gpt-realtime',
  clientSecret: 'ek_abc',
  expiresAt: Date.now() + 60_000,
};

async function start(over: Partial<DirectOpenAIOpts> = {}) {
  const sent: Array<Record<string, any>> = [];
  const fetchImpl = vi.fn(async () => new Response('v=0 answer', { status: 200 }));
  const calls: Record<string, unknown[][]> = {};
  const rec = (name: string) =>
    vi.fn((...a: unknown[]) => {
      (calls[name] ??= []).push(a);
    });
  const callbacks = {
    onTranscriptPartial: rec('partial'),
    onTranscriptFinal: rec('final'),
    onState: rec('state'),
    onTtsStart: rec('ttsStart'),
    onReplyAudio: rec('replyAudio'),
    onTtsEnd: rec('ttsEnd'),
    onBargeIn: rec('barge'),
    onLevel: vi.fn(),
    onError: rec('error'),
    onClose: vi.fn(),
  };
  const audio = { autoplay: false, srcObject: null, play: async () => {}, pause() {} };
  const opening = openDirectOpenAI({
    secret,
    stream: { getAudioTracks: () => [{ kind: 'audio' }] } as unknown as MediaStream,
    mode: 'call',
    callbacks,
    send: (f) => {
      sent.push(f);
      return true;
    },
    RTCPeerConnectionImpl: FakePeer as unknown as typeof RTCPeerConnection,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    createAudio: () => audio as unknown as HTMLAudioElement,
    ...over,
  });
  await vi.waitFor(() => expect(FakePeer.last?.remote).toBeDefined());
  const ch = FakePeer.last.channel;
  ch.open();
  const direct = await opening;
  if (direct === null) throw new Error('the call did not open');
  return { direct, ch, sent, fetchImpl, calls, callbacks };
}

const ofType = (sent: Array<Record<string, any>>, type: string) =>
  sent.filter((f) => f['type'] === type);

describe('opening the call', () => {
  test('exchanges the offer for OpenAI’s answer with the client secret, and says it is listening', async () => {
    const { fetchImpl, sent, calls } = await start();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/realtime/calls');
    expect(init.headers).toMatchObject({
      authorization: 'Bearer ek_abc',
      'content-type': 'application/sdp',
    });
    expect(init.body).toBe('v=0 offer');
    expect(FakePeer.last.remote).toEqual({ type: 'answer', sdp: 'v=0 answer' });
    expect(FakePeer.last.tracks).toHaveLength(1);
    expect(ofType(sent, 'audio.state')).toEqual([
      { type: 'audio.state', sessionId: 's1', state: 'listening' },
    ]);
    expect(calls['state']![0]).toEqual(['listening', 's1']);
  });

  test('a refusal from OpenAI is reported to the host with its code, never a quiet call', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'credit_balance_exhausted', message: 'no credits' } }),
          { status: 429 },
        ),
    );
    const sent: Array<Record<string, any>> = [];
    FakePeer.last = undefined as unknown as FakePeer;
    const direct = await openDirectOpenAI({
      secret,
      stream: { getAudioTracks: () => [] } as unknown as MediaStream,
      mode: 'call',
      callbacks: { onError() {} } as never,
      send: (f) => (sent.push(f), true),
      RTCPeerConnectionImpl: FakePeer as unknown as typeof RTCPeerConnection,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      createAudio: () => ({}) as HTMLAudioElement,
    });
    expect(direct).toBeNull();
    expect(FakePeer.last.closed).toBe(true);
    expect(sent).toEqual([
      {
        type: 'audio.direct_error',
        sessionId: 's1',
        code: 'credit_balance_exhausted',
        message: 'OpenAI refused the call (429): no credits',
      },
    ]);
  });
});

describe('a conversation', () => {
  test('the user’s words show live and are reported to the host for the chat', async () => {
    const { ch, sent, calls } = await start();
    ch.server({ type: 'input_audio_buffer.speech_started' });
    ch.server({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'u1',
      delta: 'when is ',
    });
    ch.server({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'u1',
      delta: 'my train',
    });
    ch.server({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'when is my train',
    });
    expect(calls['partial']!.at(-1)).toEqual(['when is my train']);
    expect(calls['final']![0]).toEqual(['when is my train', true]);
    const words = ofType(sent, 'audio.direct_transcript').filter((f) => f['role'] === 'user');
    expect(words.map((f) => [f['text'], f['final']])).toEqual([
      ['when is ', false],
      ['when is my train', false],
      ['when is my train', true],
    ]);
    expect(ofType(sent, 'audio.state').map((f) => f['state'])).toEqual([
      'listening',
      'transcribing',
      'thinking',
    ]);
  });

  test('the voice’s words are reported, and speaking follows the audio buffer', async () => {
    const { ch, sent, calls } = await start();
    ch.server({ type: 'response.created' });
    ch.server({ type: 'output_audio_buffer.started' });
    ch.server({ type: 'response.output_audio_transcript.delta', item_id: 'r1', delta: 'It is ' });
    ch.server({ type: 'response.output_audio_transcript.delta', item_id: 'r1', delta: 'ten.' });
    ch.server({
      type: 'response.output_audio_transcript.done',
      item_id: 'r1',
      transcript: 'It is ten.',
    });
    ch.server({ type: 'response.done', response: { status: 'completed' } });
    // The reply is still playing when the response is done.
    expect(ofType(sent, 'audio.state').at(-1)!['state']).toBe('speaking');
    ch.server({ type: 'output_audio_buffer.stopped' });
    expect(ofType(sent, 'audio.state').at(-1)!['state']).toBe('listening');
    expect(calls['ttsStart']).toHaveLength(1);
    expect(calls['ttsEnd']![0]).toEqual([false]);
    const reply = ofType(sent, 'audio.direct_transcript').filter((f) => f['role'] === 'assistant');
    expect(reply.at(-1)).toMatchObject({ itemId: 'r1', text: 'It is ten.', final: true });
  });

  test('speaking over the voice stops it and asks OpenAI what was heard, for the chat', async () => {
    const { ch, sent, calls } = await start();
    ch.server({ type: 'response.created' });
    ch.server({ type: 'output_audio_buffer.started' });
    ch.server({
      type: 'response.output_audio_transcript.delta',
      item_id: 'r1',
      delta: 'Your train is at ten and then',
    });
    ch.server({ type: 'input_audio_buffer.speech_started' });
    expect(calls['barge']).toHaveLength(1);
    expect(calls['ttsEnd']![0]).toEqual([true]);
    expect(ch.ofType('conversation.item.retrieve')).toEqual([
      { type: 'conversation.item.retrieve', item_id: 'r1' },
    ]);
    ch.server({
      type: 'conversation.item.retrieved',
      item: { id: 'r1', content: [{ transcript: 'Your train is at' }] },
    });
    expect(ofType(sent, 'audio.direct_transcript').at(-1)).toMatchObject({
      role: 'assistant',
      itemId: 'r1',
      text: 'Your train is at',
      final: true,
      cut: true,
    });
  });

  test('usage and failures are reported to the host', async () => {
    const { ch, sent } = await start();
    ch.server({
      type: 'response.done',
      response: { status: 'completed', usage: { input_tokens: 5 } },
    });
    expect(ofType(sent, 'audio.direct_usage')).toEqual([
      { type: 'audio.direct_usage', sessionId: 's1', usage: { input_tokens: 5 } },
    ]);
    ch.server({ type: 'error', error: { code: 'server_error', message: 'boom' } });
    expect(ofType(sent, 'audio.direct_error')[0]).toMatchObject({
      code: 'server_error',
      message: expect.stringContaining('boom'),
    });
    ch.server({
      type: 'response.done',
      response: { status: 'failed', status_details: { error: { code: 'x', message: 'bad' } } },
    });
    expect(ofType(sent, 'audio.direct_error')).toHaveLength(2);
  });
});

describe('tools and pushes', () => {
  test('a tool call goes to the host; its answer goes back to OpenAI with a reply asked for', async () => {
    const { ch, sent, direct } = await start();
    ch.server({
      type: 'response.function_call_arguments.done',
      call_id: 'call_1',
      name: 'pass_to_agent',
      arguments: '{"request":"x"}',
    });
    expect(ofType(sent, 'audio.direct_tool_call')).toEqual([
      {
        type: 'audio.direct_tool_call',
        sessionId: 's1',
        callId: 'call_1',
        name: 'pass_to_agent',
        arguments: '{"request":"x"}',
      },
    ]);
    direct.onHostFrame({
      type: 'audio.direct_tool_result',
      sessionId: 's1',
      callId: 'call_1',
      output: '{"result":"received"}',
    });
    expect(ch.ofType('conversation.item.create')[0]!['item']).toEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: '{"result":"received"}',
    });
    expect(ch.ofType('response.create')).toHaveLength(1);
  });

  test('one response at a time: asks made during a response wait, and plain ones coalesce', async () => {
    const { ch, direct } = await start();
    const say = (text: string) =>
      direct.onHostFrame({ type: 'audio.direct_say', sessionId: 's1', text, verbatim: false });
    say('first');
    expect(ch.ofType('response.create')).toHaveLength(1);
    say('second');
    say('third');
    expect(ch.ofType('response.create')).toHaveLength(1);
    ch.server({ type: 'response.created' });
    ch.server({ type: 'response.done', response: { status: 'completed' } });
    // The two held asks became one reply covering both items.
    expect(ch.ofType('response.create')).toHaveLength(2);
    expect(ch.ofType('conversation.item.create')).toHaveLength(3);
  });

  test('a verbatim line is read out outside the conversation', async () => {
    const { ch, direct } = await start();
    direct.onHostFrame({
      type: 'audio.direct_say',
      sessionId: 's1',
      text: 'Goodbye',
      verbatim: true,
    });
    expect(ch.ofType('response.create')[0]).toMatchObject({
      response: {
        conversation: 'none',
        instructions: expect.stringContaining('Goodbye'),
      },
    });
  });
});

describe('hands-free keeps the address gate', () => {
  const handsFree = { mode: 'hands-free' as const, addressWord: 'patch' };
  const heard = (ch: FakeChannel, id: string, text: string): void => {
    ch.server({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: id,
      delta: text,
    });
    ch.server({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: id,
      transcript: text,
    });
  };

  test('words not addressed to Patch are shown as not sent, dropped from the conversation and never reach the chat', async () => {
    const { ch, sent, calls } = await start(handsFree);
    heard(ch, 'u1', 'pass the tape measure');
    expect(calls['final']![0]).toEqual(['pass the tape measure', false]);
    expect(ch.ofType('conversation.item.delete')).toEqual([
      { type: 'conversation.item.delete', item_id: 'u1' },
    ]);
    expect(ch.ofType('response.create')).toHaveLength(0);
    expect(ofType(sent, 'audio.direct_transcript').filter((f) => f['text'] !== '')).toHaveLength(0);
  });

  test('addressed words are a turn: reported, and the reply asked for', async () => {
    const { ch, sent, calls } = await start(handsFree);
    heard(ch, 'u2', 'hey patch what is next');
    expect(calls['final']![0]).toEqual(['hey patch what is next', true]);
    expect(ofType(sent, 'audio.direct_transcript').at(-1)).toMatchObject({
      role: 'user',
      final: true,
      text: 'hey patch what is next',
    });
    expect(ch.ofType('response.create')).toHaveLength(1);
  });

  test('switching to hands-free tells the server not to answer by itself', async () => {
    const { ch, direct } = await start();
    direct.setMode('hands-free');
    expect(ch.ofType('session.update')[0]!['session'].audio.input.turn_detection).toEqual({
      type: 'server_vad',
      create_response: false,
      interrupt_response: false,
    });
  });
});

describe('video and ending', () => {
  test('only the latest picture is kept, and it goes when the camera stops', async () => {
    const { ch, direct } = await start();
    const frame = (data: string) =>
      ({
        type: 'audio.video_frame',
        sessionId: 's1',
        source: 'camera',
        mimeType: 'image/jpeg',
        data,
      }) as const;
    direct.onVideoFrame(frame('AAA'));
    direct.onVideoFrame(frame('BBB'));
    const created = ch.ofType('conversation.item.create');
    expect(created[1]!['item'].content[0].image_url).toBe('data:image/jpeg;base64,BBB');
    expect(ch.ofType('conversation.item.delete')).toEqual([
      { type: 'conversation.item.delete', item_id: created[0]!['item'].id },
    ]);
    direct.onVideoState(false);
    expect(ch.ofType('conversation.item.delete')).toHaveLength(2);
  });

  test('close tears the connection down', async () => {
    const { direct, ch } = await start();
    direct.close();
    expect(FakePeer.last.closed).toBe(true);
    expect(ch.readyState).toBe('closed');
  });
});
