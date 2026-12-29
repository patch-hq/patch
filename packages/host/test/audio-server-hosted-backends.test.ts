// audio/server.ts × hosted voice backends (spec/07 § Voice — a config matrix).
//
// Every conversation surface a phone/web/desktop can open — hands-free, call —
// on every backend — local, gemini, openai — over a REAL audio WSS against
// fully faked providers: the Gemini Live and OpenAI Realtime sockets are
// in-memory fakes (the `geminiWsCtor` / `openaiWsCtor` hooks), and Whisper is a
// fake transcriber. No request leaves this process — both providers are paid
// APIs and this suite must never spend. Dictation on Deepgram is covered in
// audio-server-native-tier.test.ts.

import { audioServerOptions } from './helpers/audioServerOptions.js';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import { fakeVoiceAgentLink, emptyToolbox } from './helpers/fakeVoiceAgentLink.js';
import { describe, test, expect, afterEach, vi } from 'vitest';
import pino from 'pino';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ElevenLabsAgentRegistry } from '../src/audio/elevenlabs-registry.js';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { WebSocket as WsSocket } from 'ws';
import {
  startAudioServer,
  type AudioServerHandle,
  type AudioServerOptions,
} from '../src/audio/server.js';
import { closeReason } from '../src/audio/closeCodes.js';
import type { WhisperBackend } from '../src/audio/whisper.js';
import { createKokoro } from '../src/audio/kokoro.js';
import { MockVad, type Vad, type VadFrameResult } from '../src/audio/vad.js';
import { ProviderLimits } from '../src/audio/providerLimits.js';
import { engineCostUsd } from '../src/audio/voiceCost.js';
import { DEFAULT_GEMINI_LIVE_MODEL } from '../src/audio/gemini-live.js';
import type { OpenAIWsCtor } from '../src/audio/openai-realtime.js';
import {
  encodeAudio,
  decodeAudio,
  DEFAULT_VOICE_AGENT,
  DEFAULT_VOICE_CONFIG,
  type AudioEvent,
  type AudioSessionMode,
  type AudioSessionRole,
  type AudioSurfaceKind,
  type VoiceAgentProvider,
  type VoiceAgentSetting,
  type VoiceConfig,
  type VoiceTones,
} from '@patch/wire/audio';
import { voiceTestKeys } from './helpers/voiceToken.js';
import { AUDIO_SOCKET } from './helpers/audioSocket.js';

const voiceKeys = voiceTestKeys();
const logger = pino({ level: 'silent' });

function mintToken(
  sessionId: string,
  surfaceId = 'surf',
  agent?: VoiceAgentSetting,
): Promise<string> {
  return voiceKeys.mint({
    accountId: 'a',
    surfaceId,
    sessionId,
    chatId: 'c1',
    ...(agent ? { agent } : {}),
  });
}

/** A connected surface: every JSON frame it has received, and how its socket closed. */
interface Surface {
  ws: WebSocket;
  events: AudioEvent[];
  closed: Promise<number>;
}

async function openSurface(
  port: string,
  sessionId: string,
  role: AudioSessionRole,
  mode?: AudioSessionMode,
  agent?: VoiceAgentSetting,
  surfaceKind: AudioSurfaceKind = 'mobile',
  extra: { followUpSeconds?: 10 | 30 | 60; turnComplete?: number } = {},
): Promise<Surface> {
  const ws = new WebSocket(`ws+unix:${port}:/audio/${sessionId}`);
  const events: AudioEvent[] = [];
  ws.on('message', (data: Buffer, isBinary: boolean) => {
    if (!isBinary) events.push(decodeAudio(data));
  });
  const closed = new Promise<number>((resolve) =>
    ws.once('close', (code: number) => resolve(code)),
  );
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(
    encodeAudio({
      type: 'audio.session_start',
      sessionId,
      accountId: 'a',
      surfaceId: 'surf',
      surfaceKind,
      chatId: 'c1',
      role,
      token: await mintToken(sessionId, 'surf', agent),
      ...(mode ? { mode } : {}),
      ...extra,
    }),
  );
  return { ws, events, closed };
}

class FakeGeminiWs extends EventEmitter {
  sent: string[] = [];
  constructor(public readonly url: string) {
    super();
  }
  send(data: string): void {
    this.sent.push(data);
    if ((JSON.parse(data) as { setup?: unknown }).setup) {
      queueMicrotask(() => this.emit('message', JSON.stringify({ setupComplete: {} }), false));
    }
  }
  close(): void {}
}

class FakeOpenAIWs extends EventEmitter {
  sent: Array<Record<string, unknown>> = [];
  constructor(
    public readonly url: string,
    public readonly opts: { headers: Record<string, string> },
  ) {
    super();
  }
  send(data: string): void {
    const msg = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(msg);
    if (msg['type'] === 'session.update' && this.sent.length === 1) {
      queueMicrotask(() => this.emit('message', JSON.stringify({ type: 'session.updated' })));
    }
  }
  close(): void {}
  /** Test helper: the provider sends an event. */
  serverSend(ev: unknown): void {
    this.emit('message', JSON.stringify(ev));
  }
}

/** A transcriber stand-in that records what it was asked to transcribe. */
function fakeTranscriber(text: string): WhisperBackend & { calls: number } {
  const t = {
    calls: 0,
    supportsLivePartials: false,
    async transcribe(): Promise<string> {
      t.calls += 1;
      return text;
    },
    async transcribeClip(): Promise<string> {
      t.calls += 1;
      return text;
    },
    async close(): Promise<void> {},
  };
  return t;
}

class SilentVad implements Vad {
  async feed(): Promise<VadFrameResult> {
    return { event: null };
  }
  reset(): void {}
  async close(): Promise<void> {}
}

/** Silero opens an utterance on the first frame of a note and the gesture, not the VAD, ends it. */
class OpeningVad extends SilentVad {
  private opened = false;
  override async feed(): Promise<VadFrameResult> {
    if (this.opened) return { prob: 0.9, event: null, state: 'speech' };
    this.opened = true;
    return { prob: 0.9, event: 'utterance_start', state: 'speech' };
  }
}

const until = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 2000, interval: 5 });

describe('audio server — hosted backends on every app surface', () => {
  let server: (AudioServerHandle & { port: string }) | undefined;
  let gemini: FakeGeminiWs[] = [];
  let openai: FakeOpenAIWs[] = [];
  let eleven: Array<{ url: string; sent: string[] }> = [];
  const elevenRest: string[] = [];
  const elevenBodies: Array<{ path: string; body: unknown }> = [];
  const submitted: Array<{ chatId: string; message: string }> = [];
  const transcribers = {
    local: fakeTranscriber('local words'),
  };

  afterEach(async () => {
    gemini = [];
    openai = [];
    eleven = [];
    elevenRest.length = 0;
    elevenBodies.length = 0;
    submitted.length = 0;
    for (const t of Object.values(transcribers)) t.calls = 0;
    if (server) await server.close();
    server = undefined;
  });

  async function start(
    voiceConfig: Partial<VoiceConfig>,
    keys: {
      gemini?: boolean;
      openai?: boolean;
      elevenlabs?: boolean;
      anthropic?: boolean;
      groq?: boolean;
    } = {
      gemini: true,
      openai: true,
    },
    extra: Partial<AudioServerOptions> = {},
  ): Promise<AudioServerHandle & { port: string }> {
    const cfg: VoiceConfig = { ...DEFAULT_VOICE_CONFIG, ...voiceConfig };
    const handle = await startAudioServer(
      audioServerOptions(voiceKeys.publicKey, {
        makeTimeline: () => ({
          beginTurn: () => ({ set() {}, finish() {} }),
        }),
        voiceAgentLink: fakeVoiceAgentLink().link,
        voiceToolbox: emptyToolbox(),
        getVoiceInstructions: () => DEFAULT_VOICE_INSTRUCTIONS,
        getVideoSharpness: () => 'low',
        getCallCostLimits: () => ({ warnUsd: 1 }),
        logger,
        whisper: transcribers.local,
        makeVad: () => new SilentVad(),
        submitUserTurn: async ({ chatId, message }) => {
          submitted.push({ chatId, message });
          return 'heavy agent reply';
        },
        getVoiceConfig: () => cfg,
        ...(keys.gemini ? { geminiApiKey: 'g-key' } : {}),
        ...(keys.openai ? { openaiApiKey: 'o-key' } : {}),
        ...(keys.elevenlabs ? { elevenLabsApiKey: 'e-key' } : {}),
        ...(keys.anthropic ? { anthropicApiKey: 'a-key' } : {}),
        ...(keys.groq ? { groqApiKey: 'q-key' } : {}),
        elevenLabsAgents: new ElevenLabsAgentRegistry(
          join(mkdtempSync(join(tmpdir(), 'el-agents-')), 'agents.json'),
          logger,
        ),
        elevenLabsFetch: (async (url: string, init: RequestInit) => {
          const path = new URL(url).pathname;
          elevenRest.push(`${init.method} ${path}`);
          if (typeof init.body === 'string')
            elevenBodies.push({ path, body: JSON.parse(init.body) });
          if (path === '/v1/convai/tools') return Response.json({ id: 't1' });
          if (path === '/v1/convai/agents/create') return Response.json({ agent_id: 'a1' });
          if (path.includes('get-signed-url'))
            return Response.json({ signed_url: 'wss://signed/c' });
          return Response.json({});
        }) as unknown as AudioServerOptions['elevenLabsFetch'],
        elevenLabsWsCtor: function (this: unknown, url: string) {
          const sent: string[] = [];
          const inst = Object.assign(new EventEmitter(), {
            url,
            sent,
            send(data: string) {
              sent.push(data);
            },
            close() {},
          });
          queueMicrotask(() => inst.emit('open'));
          eleven.push(inst);
          return inst;
        } as unknown as AudioServerOptions['elevenLabsWsCtor'],
        geminiWsCtor: function (this: unknown, url: string) {
          const inst = new FakeGeminiWs(url);
          queueMicrotask(() => inst.emit('open'));
          gemini.push(inst);
          return inst;
        } as unknown as new (url: string) => WsSocket,
        openaiWsCtor: function (
          this: unknown,
          url: string,
          opts: { headers: Record<string, string> },
        ) {
          const inst = new FakeOpenAIWs(url, opts);
          queueMicrotask(() => inst.emit('open'));
          openai.push(inst);
          return inst;
        } as unknown as OpenAIWsCtor,
        ...extra,
      }),
    );
    server = Object.assign(handle, { port: AUDIO_SOCKET });
    return server;
  }

  // --- dictation × backend -------------------------------------------------

  test('dictation on Whisper: a committed note is transcribed by the host and dials no realtime session', async () => {
    const s = await start(
      { dictation: { phone: 'whisper', computer: 'whisper', tidy: false } },
      undefined,
      { makeVad: () => new OpeningVad() },
    );
    const surface = await openSurface(s.port, 'd-whisper', 'voice-note');
    await until(() => expect(surface.events.some((e) => e.type === 'audio.state')).toBe(true));
    surface.ws.send(Buffer.from(new Int16Array(3840).fill(3000).buffer), { binary: true });
    surface.ws.send(Buffer.from(new Int16Array(3840).fill(3000).buffer), { binary: true });
    await new Promise((r) => setTimeout(r, 20));
    surface.ws.send(encodeAudio({ type: 'audio.session_end', reason: 'committed' }));
    await until(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]!.message).toContain('local words');
    expect(transcribers.local.calls).toBe(1);
    expect(gemini).toHaveLength(0);
    expect(openai).toHaveLength(0);
    surface.ws.close();
  });

  // --- one conversation with the chat, and call cost (spec/07) -------------

  test('a Gemini call writes into the chat, is findable by chat, and is costed when it ends', async () => {
    const log: string[] = [];
    const started: string[] = [];
    const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
    const s = await start({}, undefined, {
      ...on('gemini'),
      makeTimeline: () => ({
        beginTurn: (chatId, role) => {
          let text = '';
          let logged = '';
          return {
            set: (t) => {
              text = t;
            },
            finish: () => {
              if (text === logged) return;
              logged = text;
              log.push(`${role === 'user' ? 'user' : 'reply'}:${chatId}:${text.trim()}`);
            },
          };
        },
      }),
      onCallStarted: (init) => started.push(init.chatId),
      onCallEnded: (info) => ended.push(info),
    });
    const surface = await openSurface(s.port, 'conv', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    expect(started).toHaveLength(1);
    const chatId = started[0]!;
    expect(s.sessionsOnChat(chatId)).toHaveLength(1);
    expect(s.sessionsOnChat('another-chat')).toHaveLength(0);

    const g = gemini[0]!;
    const say = (m: unknown): void => {
      g.emit('message', JSON.stringify(m), false);
    };
    say({ serverContent: { inputTranscription: { text: 'what is a nebula' } } });
    say({ serverContent: { outputTranscription: { text: 'A cloud of gas.' } } });
    say({
      serverContent: { turnComplete: true },
      usageMetadata: {
        promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 120 }],
        responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 40 }],
      },
    });
    expect(log).toEqual([`user:${chatId}:what is a nebula`, `reply:${chatId}:A cloud of gas.`]);

    surface.ws.send(JSON.stringify({ type: 'audio.session_end' }));
    surface.ws.close();
    await until(() => expect(ended).toHaveLength(1));
    expect(ended[0]!.chatId).toBe(chatId);
    expect(ended[0]!.engine).toEqual({
      backend: 'gemini',
      model: DEFAULT_GEMINI_LIVE_MODEL,
      tokens: { textIn: 0, audioIn: 120, imageIn: 0, cachedIn: 0, textOut: 0, audioOut: 40 },
      stt: null,
    });
    expect(ended[0]!.endedAt).toBeGreaterThanOrEqual(ended[0]!.startedAt);
  });

  // --- a provider's session limit (spec/07 § A provider's session limit) ---

  const usage = (audioIn: number, audioOut: number) => ({
    serverContent: { turnComplete: true },
    usageMetadata: {
      promptTokensDetails: [{ modality: 'AUDIO', tokenCount: audioIn }],
      responseTokensDetails: [{ modality: 'AUDIO', tokenCount: audioOut }],
    },
  });

  test('a Gemini session limit carries the call on in a new session: the surface stays on the call, hears the switch-over sound cue, and both sessions are costed as one call', async () => {
    const switched: Array<{ chatId: string }> = [];
    const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
    const s = await start({}, undefined, {
      ...on('gemini'),
      onProviderSessionSwitched: (info) => switched.push({ chatId: info.chatId }),
      onCallEnded: (info) => ended.push(info),
    });
    const surface = await openSurface(s.port, 'limit-g', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    gemini[0]!.emit('message', JSON.stringify(usage(120, 40)), false);
    gemini[0]!.emit('message', JSON.stringify({ goAway: { timeLeft: '10s' } }), false);
    gemini[0]!.emit('close', 1000, Buffer.from(''));

    await until(() => expect(gemini).toHaveLength(2));
    await until(() =>
      expect(surface.events).toContainEqual({ type: 'audio.call_switched', sessionId: 'limit-g' }),
    );
    expect(switched).toEqual([{ chatId: 'c1' }]);
    // The call is still on: no error shown, the socket is open.
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    expect(surface.ws.readyState).toBe(WebSocket.OPEN);
    // The new session starts from the start context, as a fresh call does.
    const setup = JSON.parse(gemini[1]!.sent[0]!) as {
      setup: { systemInstruction: { parts: [{ text: string }] } };
    };
    expect(setup.setup.systemInstruction.parts[0].text).toContain('THE CHAT AS IT STANDS');
    // The session the call lives on now is the new one.
    await until(() => expect(s.sessionsOnChat('c1')).toHaveLength(1));

    gemini[1]!.emit('message', JSON.stringify(usage(30, 10)), false);
    surface.ws.send(JSON.stringify({ type: 'audio.session_end' }));
    surface.ws.close();
    await until(() => expect(ended).toHaveLength(1));
    expect(ended[0]!.engine.tokens).toEqual({
      textIn: 0,
      audioIn: 150,
      imageIn: 0,
      cachedIn: 0,
      textOut: 0,
      audioOut: 50,
    });
  });

  test('an OpenAI session limit carries the call on the same way', async () => {
    const switched: unknown[] = [];
    const s = await start({}, undefined, {
      ...on('openai'),
      onProviderSessionSwitched: (info) => switched.push(info.chatId),
    });
    const surface = await openSurface(s.port, 'limit-o', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    openai[0]!.serverSend({ type: 'error', error: { code: 'session_expired', message: 'limit' } });
    await until(() => expect(openai).toHaveLength(2));
    await until(() =>
      expect(surface.events).toContainEqual({ type: 'audio.call_switched', sessionId: 'limit-o' }),
    );
    expect(switched).toEqual(['c1']);
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    surface.ws.close();
  });

  test('an ElevenLabs call limit carries the call on in a new conversation, and both are costed', async () => {
    const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
    const s = await start(
      {},
      { elevenlabs: true },
      {
        ...on('elevenlabs'),
        onCallEnded: (info) => ended.push(info),
      },
    );
    const surface = await openSurface(s.port, 'limit-e', 'voice-call', 'call');
    const meta = (id: string) =>
      JSON.stringify({
        type: 'conversation_initiation_metadata',
        conversation_initiation_metadata_event: {
          conversation_id: id,
          agent_output_audio_format: 'pcm_24000',
          user_input_audio_format: 'pcm_16000',
        },
      });
    await until(() => expect(eleven).toHaveLength(1));
    (eleven[0] as unknown as EventEmitter).emit('message', meta('conv-1'));
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    (eleven[0] as unknown as EventEmitter).emit(
      'close',
      1000,
      Buffer.from('Max call duration exceeded'),
    );
    await until(() => expect(eleven).toHaveLength(2));
    await until(() =>
      expect(surface.events).toContainEqual({ type: 'audio.call_switched', sessionId: 'limit-e' }),
    );
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    (eleven[1] as unknown as EventEmitter).emit('message', meta('conv-2'));
    surface.ws.send(JSON.stringify({ type: 'audio.session_end' }));
    surface.ws.close();
    await until(() => expect(ended).toHaveLength(1));
    expect(ended[0]!.engine.conversationIds).toEqual(['conv-1', 'conv-2']);
  });

  test('a call that cannot be carried on after its limit ends loudly, never silently', async () => {
    const s = await start({}, undefined, {
      ...on('gemini'),
      // The next session cannot be made: the timeline is what the session needs first.
      makeTimeline: (() => {
        let n = 0;
        return () => {
          if (++n > 1) throw new Error('no timeline for the second session');
          return { beginTurn: () => ({ set() {}, finish() {} }) };
        };
      })(),
    });
    const surface = await openSurface(s.port, 'limit-x', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    gemini[0]!.emit('message', JSON.stringify({ goAway: {} }), false);
    gemini[0]!.emit('close', 1000, Buffer.from(''));
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.error', code: 'voice_session_limit' }),
      ),
    );
    await surface.closed;
  });

  test('Gemini closing an idle session keeps the call on screen: a new session, the switch-over cue, no error', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'idle-g', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    gemini[0]!.emit('close', 1008, Buffer.from('Session closed due to client inactivity.'));
    await until(() => expect(gemini).toHaveLength(2));
    await until(() =>
      expect(surface.events).toContainEqual({ type: 'audio.call_switched', sessionId: 'idle-g' }),
    );
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    surface.ws.close();
  });

  test('Gemini sending goAway then closing 1008 "Requested entity was not found." keeps the call on: a new session, the switch-over cue, no error', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'gone-g', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    gemini[0]!.emit('message', JSON.stringify({ goAway: { timeLeft: '5s' } }), false);
    gemini[0]!.emit('close', 1008, Buffer.from('Requested entity was not found.'));
    await until(() => expect(gemini).toHaveLength(2));
    await until(() =>
      expect(surface.events).toContainEqual({ type: 'audio.call_switched', sessionId: 'gone-g' }),
    );
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    expect(surface.ws.readyState).toBe(WebSocket.OPEN);
    surface.ws.close();
  });

  // --- silence is indication only (spec/07 § Provider keys and failures) ---

  const silentSecond = Buffer.alloc(32000);
  const micSilentNotices = (events: AudioEvent[]) =>
    events.filter((e) => e.type === 'audio.error' && e.code === 'mic_silent');

  test('a silent microphone at the start of a call shows the notice once and keeps the call', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'mic-g', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    for (let i = 0; i < 12; i++) surface.ws.send(silentSecond, { binary: true });
    await until(() => expect(micSilentNotices(surface.events)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(micSilentNotices(surface.events)).toHaveLength(1);
    expect(gemini).toHaveLength(1);
    expect(surface.ws.readyState).toBe(WebSocket.OPEN);
    surface.ws.close();
  });

  test('a provider switch-over with digital-silence input keeps the call, and the check is not re-armed by the new session', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'mic-sw', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    for (let i = 0; i < 6; i++) surface.ws.send(silentSecond, { binary: true });
    await until(() => expect(micSilentNotices(surface.events)).toHaveLength(1));
    gemini[0]!.emit('close', 1008, Buffer.from('Requested entity was not found.'));
    await until(() => expect(gemini).toHaveLength(2));
    await until(() =>
      expect(surface.events).toContainEqual({ type: 'audio.call_switched', sessionId: 'mic-sw' }),
    );
    // Well past the 5 s a fresh check would need on the new session.
    for (let i = 0; i < 12; i++) surface.ws.send(silentSecond, { binary: true });
    await new Promise((r) => setTimeout(r, 200));
    expect(micSilentNotices(surface.events)).toHaveLength(1);
    expect(
      surface.events.filter((e) => e.type === 'audio.error' && e.code !== 'mic_silent'),
    ).toEqual([]);
    expect(gemini).toHaveLength(2);
    expect(surface.ws.readyState).toBe(WebSocket.OPEN);
    surface.ws.close();
  });

  test('Gemini closing 1008 "Requested entity was not found." with no goAway is carried on too', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'gone-g2', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    gemini[0]!.emit('close', 1008, Buffer.from('Requested entity was not found.'));
    await until(() => expect(gemini).toHaveLength(2));
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    surface.ws.close();
  });

  test('sessions that keep ending at once end the call loudly instead of reconnecting forever', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'burst-g', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    for (let i = 0; i < 3; i++) {
      await until(() => expect(gemini).toHaveLength(i + 1));
      await until(() => expect(gemini[i]!.sent.length).toBeGreaterThan(0));
      gemini[i]!.emit('close', 1006, Buffer.from(''));
    }
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.error', code: 'voice_session_limit' }),
      ),
    );
    await surface.closed;
  });

  test('a dictation is never costed as a call', async () => {
    const ended: unknown[] = [];
    const s = await start({}, undefined, {
      onCallEnded: (info) => ended.push(info),
    });
    const surface = await openSurface(s.port, 'dict', 'voice-note');
    await until(() => expect(surface.events.some((e) => e.type === 'audio.state')).toBe(true));
    surface.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(ended).toHaveLength(0);
  });

  // --- call / hands-free × provider ---------------------------------------

  /** The voice agent on `provider`, with `setup` over its default setup. */
  function on(
    provider: VoiceAgentProvider,
    setup: Partial<VoiceAgentSetting['setups'][VoiceAgentProvider]> = {},
    tones: VoiceTones = {},
  ): Partial<AudioServerOptions> {
    const agent: VoiceAgentSetting = {
      provider,
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        [provider]: { ...DEFAULT_VOICE_AGENT.setups[provider], ...setup },
      },
    };
    return { getVoiceAgent: () => agent, getVoiceTones: () => tones };
  }

  for (const mode of ['call', 'hands-free'] as const) {
    test(`${mode} on gemini dials Gemini Live with the chosen model, voice, tone and sound`, async () => {
      const s = await start({}, undefined, {
        ...on(
          'gemini',
          { model: 'models/gemini-x', voice: 'Kore', sound: { matchTone: true } },
          { 'gemini:Kore': 'Calm and sincere.' },
        ),
      });
      const surface = await openSurface(s.port, `g-${mode}`, 'voice-call', mode);
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      expect(gemini).toHaveLength(1);
      expect(openai).toHaveLength(0);
      const setup = JSON.parse(gemini[0]!.sent[0]!) as {
        setup: {
          model: string;
          generationConfig: Record<string, unknown>;
          systemInstruction: { parts: [{ text: string }] };
        };
      };
      expect(setup.setup.model).toBe('models/gemini-x');
      expect(setup.setup.generationConfig).toMatchObject({
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
        enableAffectiveDialog: true,
      });
      expect(setup.setup.systemInstruction.parts[0].text).toContain('Calm and sincere.');
      surface.ws.close();
    });

    test(`${mode} on openai dials OpenAI Realtime with the chosen model, speed and a bearer key`, async () => {
      const s = await start({}, undefined, on('openai', { model: 'gpt-x', sound: { speed: 1.2 } }));
      const surface = await openSurface(s.port, `o-${mode}`, 'voice-call', mode);
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      expect(openai).toHaveLength(1);
      expect(gemini).toHaveLength(0);
      expect(openai[0]!.url).toContain('model=gpt-x');
      expect(openai[0]!.opts.headers['Authorization']).toBe('Bearer o-key');
      const update = openai[0]!.sent[0] as {
        session: {
          audio: {
            input: { turn_detection: { create_response: boolean } };
            output: { voice: string; speed: number };
          };
        };
      };
      // hands-free is decided before audio reaches the provider, so its turn detection is a call's.
      expect(update.session.audio.input.turn_detection.create_response).toBe(true);
      expect(update.session.audio.output).toMatchObject({ voice: 'marin', speed: 1.2 });
      surface.ws.close();
    });

    test(`${mode} on openai with no key is refused as voice_key_missing`, async () => {
      const s = await start({}, { gemini: true }, on('openai'));
      const surface = await openSurface(s.port, `o-nokey-${mode}`, 'voice-call', mode);
      await surface.closed;
      const label = mode === 'call' ? 'Calls need' : 'Hands-free needs';
      expect(surface.events).toEqual([
        {
          type: 'audio.error',
          code: 'voice_key_missing',
          message: `${label} an OpenAI key. Set it up in Settings → Connected services.`,
        },
      ]);
      expect(openai).toHaveLength(0);
    });

    test(`${mode} on elevenlabs with no key is refused as voice_key_missing`, async () => {
      const s = await start({}, undefined, on('elevenlabs'));
      const surface = await openSurface(s.port, `e-nokey-${mode}`, 'voice-call', mode);
      await surface.closed;
      const label = mode === 'call' ? 'Calls need' : 'Hands-free needs';
      expect(surface.events).toEqual([
        {
          type: 'audio.error',
          code: 'voice_key_missing',
          message: `${label} an ElevenLabs key. Set it up in Settings → Connected services.`,
        },
      ]);
      expect(eleven).toHaveLength(0);
      expect(elevenRest).toHaveLength(0);
    });

    test(`${mode} on elevenlabs provisions an agent with its sound and dials its signed URL`, async () => {
      const s = await start(
        {},
        { elevenlabs: true },
        on(
          'elevenlabs',
          {
            voice: 'v-rachel',
            sound: { speechModel: 'eleven_v3_conversational', eagerness: 'eager' },
          },
          { 'elevenlabs:v-rachel': 'Warm. [whispers] secrets, [laughs] at jokes.' },
        ),
      );
      const surface = await openSurface(s.port, `e-${mode}`, 'voice-call', mode);
      await until(() => expect(eleven).toHaveLength(1));
      expect(eleven[0]!.url).toBe('wss://signed/c');
      // One client tool each: pass_to_agent, check_status, look_back, find_chats, chat_status, send_to_chat, end_call, switch_chat.
      expect(elevenRest).toEqual([
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/tools',
        'POST /v1/convai/agents/create',
        'GET /v1/convai/conversation/get-signed-url',
      ]);
      const cc = (
        elevenBodies.find((b) => b.path === '/v1/convai/agents/create')!.body as {
          conversation_config: {
            agent: { prompt: { prompt: string; llm: string } };
            tts: Record<string, unknown>;
            turn: Record<string, unknown>;
          };
        }
      ).conversation_config;
      expect(cc.agent.prompt.llm).toBe('claude-haiku-4-5');
      expect(cc.agent.prompt.prompt).toContain('Warm. [whispers] secrets');
      expect(cc.tts).toMatchObject({
        voice_id: 'v-rachel',
        model_id: 'eleven_v3_conversational',
        agent_output_audio_format: 'pcm_24000',
        suggested_audio_tags: [{ tag: 'whispers' }, { tag: 'laughs' }],
      });
      expect(cc.turn).toEqual({ turn_eagerness: 'eager' });
      // Controls the user left alone are the provider's own defaults: nothing is sent.
      for (const k of ['stability', 'similarity_boost', 'speed', 'expressive_mode'])
        expect(cc.tts).not.toHaveProperty(k);
      expect(cc.agent).not.toHaveProperty('language');
      expect(gemini).toHaveLength(0);
      expect(openai).toHaveLength(0);
      surface.ws.close();
    });
  }

  test('a session whose token carries a voice agent setup runs that one, and the account setting is left as it is', async () => {
    let account: VoiceAgentSetting = { ...DEFAULT_VOICE_AGENT, provider: 'gemini' };
    const s = await start({}, undefined, { getVoiceAgent: () => account });
    const surface = await openSurface(s.port, 'override', 'voice-call', 'call', {
      ...DEFAULT_VOICE_AGENT,
      provider: 'openai',
    });
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    expect(openai).toHaveLength(1);
    expect(gemini).toHaveLength(0);
    expect(account.provider).toBe('gemini');
    surface.ws.close();
    // The next session, with no override, is on the account's provider.
    const next = await openSurface(s.port, 'no-override', 'voice-call', 'call');
    await until(() => expect(gemini).toHaveLength(1));
    next.ws.close();
  });

  test('a stored model the provider no longer lists is refused at the start, naming it', async () => {
    const s = await start({}, undefined, {
      ...on('openai', { model: 'gpt-gone' }),
      getVoiceCatalog: () => ({ at: 1, models: [{ id: 'gpt-realtime-2.1', label: 'x' }] }),
    });
    const surface = await openSurface(s.port, 'o-gone', 'voice-call', 'call');
    await surface.closed;
    expect(surface.events[0]).toEqual({
      type: 'audio.error',
      code: 'openai_unavailable',
      message:
        "The voice agent's model gpt-gone is no longer offered by OpenAI. Choose another in Settings → Voice calls.",
    });
    expect(openai).toHaveLength(0);
  });

  test('an OpenAI session whose provider hangs up ends the surface session loudly', async () => {
    const s = await start({}, undefined, on('openai'));
    const surface = await openSurface(s.port, 'o-drop', 'voice-call', 'call');
    await until(() => expect(openai).toHaveLength(1));
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    openai[0]!.emit('close', 1003, Buffer.from('server error'));
    const code = await surface.closed;
    expect(code).toBe(4400);
    expect(surface.events).toContainEqual(
      expect.objectContaining({
        type: 'audio.error',
        code: 'openai_unavailable',
        message: expect.stringContaining('1003'),
      }),
    );
  });

  test('a provider out of credits ends the call loudly, is remembered, and the next call is refused before it dials', async () => {
    const limits = new ProviderLimits();
    const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
    const refused: Array<{ chatId: string; message: string }> = [];
    const s = await start({}, undefined, {
      ...on('openai'),
      providerLimits: limits,
      onCallEnded: (info) => ended.push(info),
      onCallRefused: (info) => refused.push(info),
    });
    const first = await openSurface(s.port, 'o-quota-1', 'voice-call', 'call');
    await until(() =>
      expect(first.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    openai[0]!.serverSend({
      type: 'error',
      error: { code: 'insufficient_quota', message: 'You exceeded your current quota' },
    });
    expect(await first.closed).toBe(4400);
    const sentence = 'OpenAI is out of credits. Switch provider in Settings → Voice calls.';
    expect(first.events).toContainEqual(
      expect.objectContaining({
        type: 'audio.error',
        code: 'voice_provider_limit',
        message: sentence,
      }),
    );
    expect(limits.get('openai')).toEqual({ provider: 'openai' });
    // The call's chat line says why it ended.
    await until(() => expect(ended).toHaveLength(1));
    expect(ended[0]!.failure).toBe(sentence);

    const second = await openSurface(s.port, 'o-quota-2', 'voice-call', 'call');
    await second.closed;
    expect(second.events).toEqual([
      { type: 'audio.error', code: 'voice_provider_limit', message: sentence },
    ]);
    expect(openai).toHaveLength(1);
    expect(refused).toEqual([{ chatId: expect.any(String), message: sentence }]);
  });

  test('a call on a provider with credits is not refused for another provider’s limit', async () => {
    const limits = new ProviderLimits();
    limits.record({ provider: 'elevenlabs' });
    const s = await start({}, undefined, { ...on('openai'), providerLimits: limits });
    const surface = await openSurface(s.port, 'o-other', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    expect(openai).toHaveLength(1);
    surface.ws.close();
  });

  for (const provider of ['gemini', 'openai', 'elevenlabs'] as const) {
    test(`a known ${provider} limit refuses the call at once, naming when credits return`, async () => {
      const limits = new ProviderLimits();
      limits.record({ provider, resetsAt: Date.now() + 3_600_000 });
      const s = await start(
        {},
        { gemini: true, openai: true, elevenlabs: true },
        {
          ...on(provider),
          providerLimits: limits,
        },
      );
      const surface = await openSurface(s.port, `known-${provider}`, 'voice-call', 'call');
      await surface.closed;
      expect(surface.events).toHaveLength(1);
      expect(surface.events[0]).toMatchObject({
        type: 'audio.error',
        code: 'voice_provider_limit',
        message: expect.stringMatching(
          / is out of credits \(resets \d\d:\d\d UTC \d+ \w+\)\. Switch provider in Settings → Voice calls\.$/,
        ),
      });
      expect(gemini).toHaveLength(0);
      expect(openai).toHaveLength(0);
      expect(eleven).toHaveLength(0);
      expect(elevenRest).toHaveLength(0);
    });
  }

  test('a Gemini session whose provider hangs up ends the surface session loudly', async () => {
    const s = await start({}, undefined, on('gemini'));
    const surface = await openSurface(s.port, 'g-drop', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    gemini[0]!.emit('close', 1008, Buffer.from('quota'));
    expect(await surface.closed).toBe(4400);
    expect(surface.events).toContainEqual(
      expect.objectContaining({ type: 'audio.error', code: 'gemini_unavailable' }),
    );
  });

  test('switching mode flips in place on the one voice agent: nothing is reconfigured at the provider', async () => {
    const s = await start({}, undefined, on('openai'));
    const surface = await openSurface(s.port, 'same-1', 'voice-call', 'call');
    await until(() =>
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.state', state: 'listening' }),
      ),
    );
    surface.ws.send(encodeAudio({ type: 'audio.mode', sessionId: 'same-1', mode: 'hands-free' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(openai[0]!.sent.filter((m) => m['type'] === 'session.update')).toHaveLength(1);
    expect(surface.events.some((e) => e.type === 'audio.error')).toBe(false);
    surface.ws.close();
  });

  // --- hands-free: one gate in front of every provider engine --------------

  describe('hands-free runs through one shared gate on every engine', () => {
    const speech = Buffer.from(new Int16Array(512).fill(8000).buffer);
    const quietFrame = Buffer.from(new Int16Array(512).buffer);

    /** An utterance of speech then silence, sent as the surface's mic frames. */
    async function say(surface: Surface): Promise<void> {
      for (let i = 0; i < 15; i++) surface.ws.send(speech, { binary: true });
      for (let i = 0; i < 12; i++) surface.ws.send(quietFrame, { binary: true });
    }

    const engines: Array<{
      name: string;
      keys: Record<string, boolean>;
      config: () => Partial<AudioServerOptions>;
      dialled: () => boolean;
      ready?: () => void;
      micAudio: () => number;
      turns: () => string[];
    }> = [
      {
        name: 'gemini',
        keys: { gemini: true },
        config: (): Partial<AudioServerOptions> => on('gemini'),
        dialled: (): boolean => gemini.length === 1,
        micAudio: (): number =>
          gemini[0]!.sent.filter((d) => {
            const f = JSON.parse(d) as { realtimeInput?: { audio?: unknown } };
            return f.realtimeInput?.audio !== undefined;
          }).length,
        turns: (): string[] =>
          gemini[0]!.sent.flatMap((d) => {
            const t = (
              JSON.parse(d) as {
                clientContent?: { turns: Array<{ parts: Array<{ text: string }> }> };
              }
            ).clientContent?.turns[0]?.parts[0]?.text;
            return t === undefined ? [] : [t];
          }),
      },
      {
        name: 'openai',
        keys: { openai: true },
        config: (): Partial<AudioServerOptions> => on('openai'),
        dialled: (): boolean => openai.length === 1,
        micAudio: (): number =>
          openai[0]!.sent.filter((m) => m['type'] === 'input_audio_buffer.append').length,
        turns: (): string[] =>
          openai[0]!.sent.flatMap((m) => {
            const item = m['item'] as { content?: Array<{ text?: string }> } | undefined;
            return m['type'] === 'conversation.item.create' && item?.content?.[0]?.text
              ? [item.content[0].text]
              : [];
          }),
      },
      {
        name: 'elevenlabs',
        keys: { elevenlabs: true },
        config: (): Partial<AudioServerOptions> => on('elevenlabs'),
        dialled: (): boolean => eleven.length === 1,
        ready: (): void => {
          (eleven[0] as unknown as EventEmitter).emit(
            'message',
            JSON.stringify({
              type: 'conversation_initiation_metadata',
              conversation_initiation_metadata_event: {
                conversation_id: 'conv-1',
                agent_output_audio_format: 'pcm_24000',
                user_input_audio_format: 'pcm_16000',
              },
            }),
          );
        },
        micAudio: (): number =>
          eleven[0]!.sent.filter((d) => 'user_audio_chunk' in (JSON.parse(d) as object)).length,
        turns: (): string[] =>
          eleven[0]!.sent.flatMap((d) => {
            const m = JSON.parse(d) as { type?: string; text?: string };
            return m.type === 'user_message' && m.text !== undefined ? [m.text] : [];
          }),
      },
    ];

    for (const e of engines) {
      test(`${e.name}: speech not addressed to Patch is reported as not sent and never reaches the provider`, async () => {
        const s = await start({}, e.keys, {
          ...e.config(),
          whisper: fakeTranscriber('pass me the tape measure'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        });
        const surface = await openSurface(s.port, `hf-no-${e.name}`, 'voice-call', 'hands-free');
        await until(() => expect(e.dialled()).toBe(true));
        e.ready?.();
        await until(() =>
          expect(surface.events).toContainEqual(
            expect.objectContaining({ type: 'audio.state', state: 'listening' }),
          ),
        );
        await say(surface);
        await until(() =>
          expect(surface.events).toContainEqual({
            type: 'audio.transcript_final',
            sessionId: `hf-no-${e.name}`,
            text: 'pass me the tape measure',
            addressed: false,
          }),
        );
        expect(e.micAudio()).toBe(0);
        expect(e.turns()).toEqual([]);
        surface.ws.close();
      });

      test(`${e.name}: addressed speech is handed to the provider as a turn, and its audio never is`, async () => {
        const s = await start({}, e.keys, {
          ...e.config(),
          whisper: fakeTranscriber('Hey Patch, what is running?'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        });
        const surface = await openSurface(s.port, `hf-yes-${e.name}`, 'voice-call', 'hands-free');
        await until(() => expect(e.dialled()).toBe(true));
        e.ready?.();
        await until(() =>
          expect(surface.events).toContainEqual(
            expect.objectContaining({ type: 'audio.state', state: 'listening' }),
          ),
        );
        await say(surface);
        await until(() => expect(e.turns()).toEqual(['Hey Patch, what is running?']));
        expect(e.micAudio()).toBe(0);
        expect(surface.events).toContainEqual({
          type: 'audio.transcript_final',
          sessionId: `hf-yes-${e.name}`,
          text: 'Hey Patch, what is running?',
        });
        surface.ws.close();
      });

      test(`${e.name}: a spoken answer to a waiting permission is used up, not handed to the provider`, async () => {
        const { link } = fakeVoiceAgentLink();
        const waiting = [
          {
            requestId: 'r1',
            request: 'use Bash: rm -rf build',
            question: 'May it',
            whole: true,
            agentToldAll: true,
          },
        ];
        link.waitingApprovals = () => waiting;
        link.answerApproval = vi.fn(() => void waiting.pop());
        const s = await start({}, e.keys, {
          ...e.config(),
          voiceAgentLink: link,
          whisper: fakeTranscriber('Hey Patch, no.'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        });
        const surface = await openSurface(s.port, `hf-perm-${e.name}`, 'voice-call', 'hands-free');
        await until(() => expect(e.dialled()).toBe(true));
        e.ready?.();
        // The voice is given the request to say as soon as the line is quiet.
        await until(() => expect(e.turns().join(' ')).toContain('rm -rf build'));
        await say(surface);
        await until(() => expect(link.answerApproval).toHaveBeenCalledWith('r1', false));
        await until(() =>
          expect(surface.events.at(-1)).toMatchObject({ type: 'audio.state', state: 'listening' }),
        );
        expect(e.turns()).toHaveLength(1);
        surface.ws.close();
      });

      test(`${e.name}: in a call the mic goes straight to the provider and the gate is not used`, async () => {
        const s = await start({}, e.keys, {
          ...e.config(),
          whisper: fakeTranscriber('pass me the tape measure'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        });
        const surface = await openSurface(s.port, `call-${e.name}`, 'voice-call', 'call');
        await until(() => expect(e.dialled()).toBe(true));
        e.ready?.();
        await until(() =>
          expect(surface.events).toContainEqual(
            expect.objectContaining({ type: 'audio.state', state: 'listening' }),
          ),
        );
        await say(surface);
        await until(() => expect(e.micAudio()).toBeGreaterThan(0));
        expect(surface.events.some((ev) => ev.type === 'audio.transcript_final')).toBe(false);
        surface.ws.close();
      });
    }

    test('Hearing you: the gate’s Silero tells the surface when speech starts, and back to listening when it was not a turn', async () => {
      const s = await start(
        {},
        { gemini: true },
        {
          ...on('gemini'),
          whisper: fakeTranscriber('pass me the tape measure'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        },
      );
      const surface = await openSurface(s.port, 'hf-hear', 'voice-call', 'hands-free');
      await until(() => expect(gemini).toHaveLength(1));
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      const before = surface.events.length;
      await say(surface);
      await until(() =>
        expect(surface.events.slice(before).filter((e) => e.type === 'audio.state')).toEqual([
          expect.objectContaining({ state: 'transcribing' }),
          expect.objectContaining({ state: 'listening' }),
        ]),
      );
      surface.ws.close();
    });

    test('speech over Patch’s reply stops it as on a call, and the rest of that reply is not played', async () => {
      const s = await start(
        {},
        { gemini: true },
        {
          ...on('gemini'),
          whisper: fakeTranscriber('patch stop'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        },
      );
      const surface = await openSurface(s.port, 'hf-barge', 'voice-call', 'hands-free');
      await until(() => expect(gemini).toHaveLength(1));
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      const reply = (): void => {
        gemini[0]!.emit(
          'message',
          JSON.stringify({
            serverContent: {
              modelTurn: {
                parts: [{ inlineData: { data: Buffer.alloc(4800).toString('base64') } }],
              },
            },
          }),
          false,
        );
      };
      reply();
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'speaking' }),
        ),
      );
      await say(surface);
      await until(() =>
        expect(surface.events).toContainEqual(expect.objectContaining({ type: 'audio.barge_in' })),
      );
      expect(surface.events).toContainEqual(
        expect.objectContaining({ type: 'audio.tts_end', bargedIn: true }),
      );
      const chunks = surface.events.filter((e) => e.type === 'audio.tts_chunk').length;
      reply();
      await new Promise((r) => setTimeout(r, 50));
      expect(surface.events.filter((e) => e.type === 'audio.tts_chunk')).toHaveLength(chunks);
      surface.ws.close();
    });

    test('the follow-up window opens when Patch stops speaking and the surface is told', async () => {
      const s = await start(
        {},
        { gemini: true },
        {
          ...on('gemini'),
          whisper: fakeTranscriber('yes go ahead'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        },
      );
      const surface = await openSurface(
        s.port,
        'hf-window',
        'voice-call',
        'hands-free',
        undefined,
        'mobile',
        { followUpSeconds: 30 },
      );
      await until(() => expect(gemini).toHaveLength(1));
      gemini[0]!.emit(
        'message',
        JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(4800).toString('base64') } }] },
          },
        }),
        false,
      );
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'speaking' }),
        ),
      );
      // The window follows Patch's state on each mic frame, so frames flow while it speaks and after.
      surface.ws.send(quietFrame, { binary: true });
      await new Promise((r) => setTimeout(r, 30));
      gemini[0]!.emit('message', JSON.stringify({ serverContent: { turnComplete: true } }), false);
      await new Promise((r) => setTimeout(r, 30));
      surface.ws.send(quietFrame, { binary: true });
      await until(() =>
        expect(surface.events).toContainEqual({
          type: 'audio.follow_up',
          sessionId: 'hf-window',
          seconds: 30,
        }),
      );
      surface.ws.close();
    });

    test('a host with no Smart Turn says so; no utterance is ended another way', async () => {
      const s = await start(
        {},
        { gemini: true },
        {
          ...on('gemini'),
          whisper: fakeTranscriber('patch hello'),
          makeVad: () => new MockVad(),
        },
      );
      const surface = await openSurface(s.port, 'hf-nost', 'voice-call', 'hands-free');
      await until(() => expect(gemini).toHaveLength(1));
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      await say(surface);
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({
            type: 'audio.error',
            message: expect.stringContaining('Smart Turn'),
          }),
        ),
      );
      expect(surface.events.some((e) => e.type === 'audio.transcript_final')).toBe(false);
      surface.ws.close();
    });

    test('a call flipped to hands-free is gated from then on, with no new provider session', async () => {
      const s = await start(
        {},
        { gemini: true },
        {
          ...on('gemini'),
          whisper: fakeTranscriber('pass me the tape measure'),
          makeVad: () => new MockVad(),
          loadTurnDetector: async () => ({ probability: async () => 1 }),
        },
      );
      const surface = await openSurface(s.port, 'flip-1', 'voice-call', 'call');
      await until(() => expect(gemini).toHaveLength(1));
      surface.ws.send(encodeAudio({ type: 'audio.mode', sessionId: 'flip-1', mode: 'hands-free' }));
      await new Promise((r) => setTimeout(r, 50));
      await say(surface);
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.transcript_final', addressed: false }),
        ),
      );
      expect(gemini).toHaveLength(1);
      surface.ws.close();
    });
  });

  test('a device on openai runs it, and gets the reply upsampled to 48 kHz', async () => {
    const s = await start({}, undefined, on('openai'));
    const ws = new WebSocket(`ws+unix:${s.port}:/audio/dev-1`);
    const events: AudioEvent[] = [];
    const binaries: Buffer[] = [];
    ws.on('message', (d: Buffer, isBinary: boolean) => {
      if (isBinary) binaries.push(d);
      else events.push(decodeAudio(d));
    });
    await new Promise<void>((r) => ws.once('open', () => r()));
    ws.send(
      encodeAudio({
        type: 'audio.session_start',
        sessionId: 'dev-1',
        accountId: 'a',
        surfaceId: 'device-kitchen',
        surfaceKind: 'device',
        deviceId: 'device-kitchen',
        chatId: 'c1',
        role: 'voice-device-conv',
        token: await mintToken('dev-1', 'device-kitchen'),
      }),
    );
    await until(() => expect(openai).toHaveLength(1));
    // Two 20 ms pieces of 24 kHz audio from the provider.
    const piece = Buffer.alloc(480 * 2);
    for (let i = 0; i < 480; i++) piece.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2);
    for (let k = 0; k < 2; k++) {
      openai[0]!.serverSend({
        type: 'response.output_audio.delta',
        delta: piece.toString('base64'),
      });
    }
    await until(() => expect(binaries.length).toBe(2));
    const samples = binaries.reduce((n, b) => n + b.length / 2, 0);
    // 960 in at 24 kHz is 1920 at 48 kHz, less the 32 held back for the next piece.
    expect(samples).toBe(1920 - 32);
    expect(events.some((e) => e.type === 'audio.error')).toBe(false);
    ws.close();
  });

  // --- the Local voice agent: the host's own cascade (cascade.ts) -----------

  describe('OpenAI run by the surface (web and desktop)', () => {
    const openaiAgent: VoiceAgentSetting = {
      provider: 'openai',
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        openai: { ...DEFAULT_VOICE_AGENT.setups.openai, model: 'gpt-x' },
      },
    };
    const secrets: Array<{ headers: Record<string, string>; body: any }> = [];
    const mintStub = (async (
      _url: string,
      init: { headers: Record<string, string>; body: string },
    ) => {
      secrets.push({ headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ value: 'ek_1', expires_at: 4_000_000_000 }));
    }) as unknown as typeof fetch;
    const direct = (): Partial<AudioServerOptions> => ({
      getVoiceAgent: () => openaiAgent,
      openaiFetch: mintStub,
      openaiSecretsUrl: 'https://openai.test/client_secrets',
    });

    for (const kind of ['web', 'desktop'] as const) {
      test(`${kind}: the call is handed a client secret, and the host never dials OpenAI`, async () => {
        secrets.length = 0;
        const s = await start({}, undefined, direct());
        const surface = await openSurface(
          s.port,
          `d-${kind}`,
          'voice-call',
          undefined,
          undefined,
          kind,
        );
        await until(() =>
          expect(surface.events.some((e) => e.type === 'audio.direct_session')).toBe(true),
        );
        expect(openai).toHaveLength(0);
        expect(secrets[0]!.headers['authorization']).toBe('Bearer o-key');
        expect(secrets[0]!.body.session.model).toBe('gpt-x');
        const frame = surface.events.find((e) => e.type === 'audio.direct_session')!;
        expect(frame).toMatchObject({ clientSecret: 'ek_1', model: 'gpt-x' });
        expect(JSON.stringify(surface.events)).not.toContain('o-key');
        surface.ws.close();
      });
    }

    test('hands-free is never run by the surface: its mic must pass the host’s gate, so it is relayed', async () => {
      secrets.length = 0;
      const s = await start({}, undefined, direct());
      const surface = await openSurface(
        s.port,
        'd-hf',
        'voice-call',
        'hands-free',
        undefined,
        'web',
      );
      await until(() => expect(openai).toHaveLength(1));
      expect(surface.events.some((e) => e.type === 'audio.direct_session')).toBe(false);
      expect(secrets).toHaveLength(0);
      surface.ws.close();
    });

    test('a mobile call is still relayed through the host', async () => {
      secrets.length = 0;
      const s = await start({}, undefined, direct());
      const surface = await openSurface(s.port, 'd-mobile', 'voice-call');
      await until(() => expect(openai).toHaveLength(1));
      expect(secrets).toHaveLength(0);
      expect(surface.events.some((e) => e.type === 'audio.direct_session')).toBe(false);
      surface.ws.close();
    });

    test('a tool call and the surface’s state go through the socket; the answer comes back', async () => {
      const s = await start({}, undefined, direct());
      const surface = await openSurface(
        s.port,
        'd-tool',
        'voice-call',
        undefined,
        undefined,
        'web',
      );
      await until(() =>
        expect(surface.events.some((e) => e.type === 'audio.direct_session')).toBe(true),
      );
      surface.ws.send(
        encodeAudio({ type: 'audio.state', sessionId: 'd-tool', state: 'listening' }),
      );
      surface.ws.send(
        encodeAudio({
          type: 'audio.direct_tool_call',
          sessionId: 'd-tool',
          callId: 'call_9',
          name: 'check_status',
          arguments: '{}',
        }),
      );
      await until(() =>
        expect(surface.events.some((e) => e.type === 'audio.direct_tool_result')).toBe(true),
      );
      expect(surface.events.find((e) => e.type === 'audio.direct_tool_result')).toMatchObject({
        callId: 'call_9',
      });
      surface.ws.close();
    });

    test('the direct frames are refused on a call the host relays', async () => {
      const s = await start({}, undefined, direct());
      const surface = await openSurface(s.port, 'd-refused', 'voice-call');
      await until(() => expect(openai).toHaveLength(1));
      surface.ws.send(
        encodeAudio({
          type: 'audio.direct_usage',
          sessionId: 'd-refused',
          usage: {},
        }),
      );
      await until(() =>
        expect(surface.events.find((e) => e.type === 'audio.error')).toMatchObject({
          code: 'invalid_frame',
        }),
      );
      surface.ws.close();
    });

    test('a dropped connection ends the call at once: there is no provider session to hold', async () => {
      const s = await start({}, undefined, direct());
      const surface = await openSurface(
        s.port,
        'd-drop',
        'voice-call',
        undefined,
        undefined,
        'web',
      );
      await until(() =>
        expect(surface.events.some((e) => e.type === 'audio.direct_session')).toBe(true),
      );
      expect(s.activeCount()).toBe(1);
      surface.ws.terminate();
      await until(() => expect(s.activeCount()).toBe(0));
    });
  });

  describe('Local', () => {
    const localSetup = (
      over: Partial<VoiceAgentSetting['setups']['local']> = {},
    ): Partial<AudioServerOptions> => {
      const agent: VoiceAgentSetting = {
        provider: 'local',
        setups: {
          ...DEFAULT_VOICE_AGENT.setups,
          local: {
            stt: { engine: 'parakeet' },
            model: { provider: 'openai', id: 'gpt-6-luna' },
            tts: { backend: 'kokoro' },
            sound: {},
            ...over,
          },
        },
      };
      return { getVoiceAgent: () => agent };
    };
    const sse = (...chunks: unknown[]): Response =>
      new Response(
        chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );

    test('a call with no key for its text model is refused, naming the key', async () => {
      const s = await start({}, { gemini: true }, localSetup());
      const surface = await openSurface(s.port, 'l-nokey', 'voice-call', 'call');
      await surface.closed;
      expect(surface.events).toEqual([
        {
          type: 'audio.error',
          code: 'voice_key_missing',
          message: 'Calls need an OpenAI key. Set it up in Settings → Connected services.',
        },
      ]);
    });

    test('a stored model its provider no longer lists is refused on the call, naming it', async () => {
      const s = await start(
        {},
        { openai: true },
        {
          ...localSetup({ model: { provider: 'openai', id: 'gpt-5.4-nano' } }),
          getVoiceCatalog: () => ({
            at: 1,
            localModels: [{ id: 'gpt-6-luna', label: 'GPT-6 Luna' }],
          }),
        },
      );
      const surface = await openSurface(s.port, 'l-gone', 'voice-call', 'call');
      await surface.closed;
      expect(surface.events).toEqual([
        {
          type: 'audio.error',
          code: 'local_unavailable',
          message:
            'The saved Thinking model, GPT-5.4 Nano, is unavailable: OpenAI no longer lists it. Choose another in Settings → Voice calls → Thinking model.',
        },
      ]);
    });

    test('a listed model with no price runs, and its call cost is unknown', async () => {
      const requests: Array<{ body: { model: string } }> = [];
      const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
      const s = await start(
        {},
        { openai: true },
        {
          ...localSetup({ model: { provider: 'openai', id: 'gpt-9-unpriced' } }),
          getVoiceCatalog: () => ({
            at: 1,
            localModels: [{ id: 'gpt-9-unpriced', label: 'gpt-9-unpriced' }],
          }),
          makeVad: () => new MockVad(),
          resolveSpeechToText: () => fakeTranscriber('hello'),
          ttsFor: () => createKokoro({ backend: 'mock', logger }),
          onCallEnded: (info) => ended.push(info),
          cascadeFetch: (async (_url: string, init: RequestInit) => {
            requests.push({ body: JSON.parse(init.body as string) });
            return sse(
              { choices: [{ delta: { content: 'Hi there.' } }] },
              { choices: [], usage: { prompt_tokens: 100, completion_tokens: 3 } },
            );
          }) as unknown as typeof fetch,
        },
      );
      const surface = await heard(s);
      expect(requests[0]!.body.model).toBe('gpt-9-unpriced');
      surface.ws.send(JSON.stringify({ type: 'audio.session_end' }));
      surface.ws.close();
      await until(() => expect(ended).toHaveLength(1));
      expect(engineCostUsd('gpt-9-unpriced', ended[0]!.engine!.tokens)).toBeNull();
    });

    test('a call hears the user, asks the text model, speaks its answer, and is costed as a cascade', async () => {
      const requests: Array<{ url: string; body: { model: string; messages: unknown[] } }> = [];
      const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
      const s = await start({}, undefined, {
        ...localSetup(),
        makeVad: () => new MockVad(),
        resolveSpeechToText: () => fakeTranscriber('what is a nebula'),
        ttsFor: () => createKokoro({ backend: 'mock', logger }),
        onCallEnded: (info) => ended.push(info),
        cascadeFetch: (async (url: string, init: RequestInit) => {
          requests.push({ url, body: JSON.parse(init.body as string) });
          return sse(
            { choices: [{ delta: { content: 'A cloud of gas. ' } }] },
            { choices: [{ delta: { content: 'It makes stars.' } }] },
            {
              choices: [],
              usage: {
                prompt_tokens: 1000,
                completion_tokens: 20,
                prompt_tokens_details: { cached_tokens: 400 },
              },
            },
          );
        }) as unknown as typeof fetch,
      });
      const surface = await openSurface(s.port, 'l-call', 'voice-call', 'call');
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      const loud = Buffer.alloc(960);
      for (let i = 0; i < 480; i++) loud.writeInt16LE(8000, i * 2);
      for (let i = 0; i < 10; i++) surface.ws.send(loud, { binary: true });
      for (let i = 0; i < 20; i++) surface.ws.send(Buffer.alloc(960), { binary: true });
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.transcript_final', text: 'what is a nebula' }),
        ),
      );
      await until(() => expect(surface.events.map((e) => e.type)).toContain('audio.tts_end'));
      expect(surface.events.some((e) => e.type === 'audio.tts_chunk')).toBe(true);
      expect(requests[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
      expect(requests[0]!.body.model).toBe('gpt-6-luna');

      surface.ws.send(JSON.stringify({ type: 'audio.session_end' }));
      surface.ws.close();
      await until(() => expect(ended).toHaveLength(1));
      expect(ended[0]!.engine).toMatchObject({
        backend: 'cascade',
        model: 'gpt-6-luna',
        tokens: { textIn: 600, cachedIn: 400, textOut: 20 },
        tts: { backend: 'kokoro' },
      });
    });

    const heard = async (s: { port: string }) => {
      const surface = await openSurface(s.port, 'l-call', 'voice-call', 'call');
      await until(() =>
        expect(surface.events).toContainEqual(
          expect.objectContaining({ type: 'audio.state', state: 'listening' }),
        ),
      );
      const loud = Buffer.alloc(960);
      for (let i = 0; i < 480; i++) loud.writeInt16LE(8000, i * 2);
      for (let i = 0; i < 10; i++) surface.ws.send(loud, { binary: true });
      for (let i = 0; i < 20; i++) surface.ws.send(Buffer.alloc(960), { binary: true });
      await until(() => expect(surface.events.map((e) => e.type)).toContain('audio.tts_end'));
      return surface;
    };

    test('a Groq model is called on Groq with the account key, over the OpenAI protocol', async () => {
      const requests: Array<{ url: string; auth: string; body: { model: string } }> = [];
      const s = await start(
        {},
        { groq: true },
        {
          ...localSetup({ model: { provider: 'groq', id: 'openai/gpt-oss-20b' } }),
          makeVad: () => new MockVad(),
          resolveSpeechToText: () => fakeTranscriber('what is a nebula'),
          ttsFor: () => createKokoro({ backend: 'mock', logger }),
          cascadeFetch: (async (url: string, init: RequestInit) => {
            requests.push({
              url,
              auth: (init.headers as Record<string, string>)['authorization']!,
              body: JSON.parse(init.body as string),
            });
            return sse(
              { choices: [{ delta: { content: 'A cloud of gas.' } }] },
              { choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } },
            );
          }) as unknown as typeof fetch,
        },
      );
      await heard(s);
      expect(requests[0]).toMatchObject({
        url: 'https://api.groq.com/openai/v1/chat/completions',
        auth: 'Bearer q-key',
        body: { model: 'openai/gpt-oss-20b', reasoning_effort: 'low' },
      });
    });

    test('a Claude model is called on Anthropic with the account key, over the Messages protocol', async () => {
      const requests: Array<{
        url: string;
        headers: Record<string, string>;
        body: { model: string; stream: boolean; messages: unknown[] };
      }> = [];
      const ended: Array<Parameters<NonNullable<AudioServerOptions['onCallEnded']>>[0]> = [];
      const event = (name: string, data: unknown): string =>
        `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
      const s = await start(
        {},
        { anthropic: true },
        {
          ...localSetup({ model: { provider: 'anthropic', id: 'claude-haiku-5-5' } }),
          makeVad: () => new MockVad(),
          resolveSpeechToText: () => fakeTranscriber('what is a nebula'),
          ttsFor: () => createKokoro({ backend: 'mock', logger }),
          onCallEnded: (info) => ended.push(info),
          cascadeFetch: (async (url: string, init: RequestInit) => {
            requests.push({
              url,
              headers: init.headers as Record<string, string>,
              body: JSON.parse(init.body as string),
            });
            return new Response(
              event('message_start', {
                type: 'message_start',
                message: { usage: { input_tokens: 700, cache_read_input_tokens: 300 } },
              }) +
                event('content_block_start', {
                  type: 'content_block_start',
                  index: 0,
                  content_block: { type: 'text' },
                }) +
                event('content_block_delta', {
                  type: 'content_block_delta',
                  index: 0,
                  delta: { type: 'text_delta', text: 'A cloud of gas. ' },
                }) +
                event('content_block_delta', {
                  type: 'content_block_delta',
                  index: 0,
                  delta: { type: 'text_delta', text: 'It makes stars.' },
                }) +
                event('message_delta', { type: 'message_delta', usage: { output_tokens: 12 } }) +
                event('message_stop', { type: 'message_stop' }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }) as unknown as typeof fetch,
        },
      );
      const surface = await heard(s);
      expect(requests[0]!.url).toBe('https://api.anthropic.com/v1/messages');
      expect(requests[0]!.headers['x-api-key']).toBe('a-key');
      expect(requests[0]!.body).toMatchObject({
        model: 'claude-haiku-5-5',
        stream: true,
        output_config: { effort: 'low' },
      });
      surface.ws.send(JSON.stringify({ type: 'audio.session_end' }));
      surface.ws.close();
      await until(() => expect(ended).toHaveLength(1));
      expect(ended[0]!.engine).toMatchObject({
        backend: 'cascade',
        model: 'claude-haiku-5-5',
        tokens: { textIn: 700, cachedIn: 300, textOut: 12 },
      });
    });

    test('a Claude model with no Anthropic key on the account is refused, naming the key', async () => {
      const s = await start(
        {},
        { openai: true },
        localSetup({
          model: { provider: 'anthropic', id: 'claude-haiku-5-5' },
        }),
      );
      const surface = await openSurface(s.port, 'l-nokey', 'voice-call', 'call');
      await surface.closed;
      expect(surface.events).toEqual([
        {
          type: 'audio.error',
          code: 'voice_key_missing',
          message: 'Calls need an Anthropic key. Set it up in Settings → Connected services.',
        },
      ]);
    });
  });
});

describe('closeReason', () => {
  test('caps a close reason at 123 bytes on a character boundary', () => {
    const msg = `${'x'.repeat(121)}→ tail`;
    const reason = closeReason(msg);
    expect(Buffer.byteLength(reason, 'utf8')).toBeLessThanOrEqual(123);
    expect(reason).toBe('x'.repeat(121));
    expect(closeReason('short → fine')).toBe('short → fine');
  });
});
