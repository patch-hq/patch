// Video and spend guards through the audio server, against a fully mocked
// Gemini socket (spec/07 § Video on a call, § Spend guards): a frame sent up a
// call reaches the provider untouched, a session that takes no video says so,
// the cost warning and the shut-off reach the surface.

import { makeCalls } from './helpers/calls.js';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import { fakeVoiceAgentLink, emptyToolbox } from './helpers/fakeVoiceAgentLink.js';
import { describe, test, expect, afterEach } from 'vitest';
import pino from 'pino';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { WebSocket as WsSocket } from 'ws';
import { startAudioServer, type AudioServerHandle } from '../src/audio/server.js';
import type { CostLimits } from '../src/audio/call-cost-guard.js';
import { createWhisper } from '../src/audio/whisper.js';
import { createKokoro } from '../src/audio/kokoro.js';
import { MockVad } from '../src/audio/vad.js';
import {
  encodeAudio,
  decodeAudio,
  DEFAULT_VOICE_CONFIG,
  DEFAULT_VOICE_AGENT,
  type AudioEvent,
} from '@patch/wire/audio';

const SECRET = 'unit-test-internal-token-aaaaaaaaaa';
const logger = pino({ level: 'silent' });

function mintToken(sessionId: string): string {
  const obj = {
    accountId: 'a',
    surfaceId: 'surf',
    sessionId,
    chatId: 'c1',
    exp: Date.now() + 60_000,
    jti: `jti-${Math.random().toString(36).slice(2)}`,
  };
  const claimsB64 = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const sig = createHmac('sha256', SECRET).update(claimsB64).digest().toString('base64url');
  return `${claimsB64}.${sig}`;
}

class FakeGeminiWs extends EventEmitter {
  sent: string[] = [];
  closed = false;
  send(data: string): void {
    this.sent.push(data);
    if ((JSON.parse(data) as { setup?: unknown }).setup) {
      queueMicrotask(() => this.emit('message', JSON.stringify({ setupComplete: {} }), false));
    }
  }
  close(): void {
    this.closed = true;
  }
}

let instances: FakeGeminiWs[] = [];

interface Surface {
  ws: WebSocket;
  events: AudioEvent[];
  closes: Array<{ code: number; reason: string }>;
}

async function connect(port: number, sessionId: string): Promise<Surface> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/audio/${sessionId}`);
  const s: Surface = { ws, events: [], closes: [] };
  ws.on('message', (data: Buffer | string, isBinary: boolean) => {
    if (!isBinary) s.events.push(decodeAudio(data as string | Buffer));
  });
  ws.on('close', (code, reason) => s.closes.push({ code, reason: reason.toString() }));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return s;
}

const until = async (check: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe('audio server — video and spend guards', () => {
  let server: (AudioServerHandle & { port: number }) | undefined;
  afterEach(async () => {
    instances = [];
    if (server) await server.close();
    server = undefined;
  });

  async function start(
    limits: CostLimits = { warnUsd: 100 },
  ): Promise<AudioServerHandle & { port: number }> {
    const handle = await startAudioServer({
      calls: makeCalls().calls,
      makeTimeline: () => ({ userSaid() {}, beginReply: () => ({ set() {}, finish() {} }) }),
      voiceAgentLink: fakeVoiceAgentLink().link,
      voiceToolbox: emptyToolbox(),
      getVoiceInstructions: () => DEFAULT_VOICE_INSTRUCTIONS,
      getVideoSharpness: () => 'high',
      getCallCostLimits: () => limits,
      host: '127.0.0.1',
      port: 0,
      logger,
      internalToken: SECRET,
      whisper: createWhisper({ backend: 'mock', logger }),
      tts: createKokoro({ backend: 'mock', logger }),
      makeVad: () => new MockVad(),
      submitUserTurn: async () => 'mock reply',
      chatExists: () => true,
      getVoiceConfig: () => DEFAULT_VOICE_CONFIG,
      getVoiceAgent: () => DEFAULT_VOICE_AGENT,
      geminiApiKey: () => 'test-key',
      geminiWsCtor: function (this: unknown): FakeGeminiWs {
        const inst = new FakeGeminiWs();
        queueMicrotask(() => inst.emit('open'));
        instances.push(inst);
        return inst;
      } as unknown as new (url: string) => WsSocket,
    });
    server = Object.assign(handle, { port: handle.address().port });
    return server;
  }

  async function startCall(sessionId: string): Promise<Surface> {
    const srv = await start();
    return dial(srv.port, sessionId);
  }

  async function dial(
    port: number,
    sessionId: string,
    role: 'voice-call' | 'voice-note' = 'voice-call',
  ) {
    const surface = await connect(port, sessionId);
    surface.ws.send(
      encodeAudio({
        type: 'audio.session_start',
        sessionId,
        accountId: 'a',
        surfaceId: 'surf',
        surfaceKind: 'web',
        chatId: 'c1',
        role,
        token: mintToken(sessionId),
      }),
    );
    return surface;
  }

  const frame = (sessionId: string) =>
    encodeAudio({
      type: 'audio.video_frame',
      sessionId,
      source: 'camera',
      mimeType: 'image/jpeg',
      data: 'QUJD',
    });

  test('a frame sent up a call reaches Gemini as a realtimeInput video blob, untouched', async () => {
    const s = await startCall('s-video-1');
    await until(() => instances.length === 1 && instances[0]!.sent.length > 0);
    await new Promise((r) => setTimeout(r, 50));
    s.ws.send(encodeAudio({ type: 'audio.video_state', sessionId: 's-video-1', on: true }));
    s.ws.send(frame('s-video-1'));
    await until(() => instances[0]!.sent.some((m) => m.includes('"video"')));
    const sent = instances[0]!.sent.map((m) => JSON.parse(m) as Record<string, unknown>);
    expect(
      sent.find((m) => 'realtimeInput' in m && 'video' in (m['realtimeInput'] as object)),
    ).toEqual({
      realtimeInput: { video: { data: 'QUJD', mimeType: 'image/jpeg' } },
    });
    // High sharpness reaches the provider's setup.
    expect(
      (sent[0] as { setup: { generationConfig: { mediaResolution: string } } }).setup
        .generationConfig.mediaResolution,
    ).toBe('MEDIA_RESOLUTION_HIGH');
    s.ws.close();
  });

  test('a frame sent to a session that takes no video is refused loudly, and the session lives', async () => {
    const srv = await start();
    const s = await dial(srv.port, 's-note-1', 'voice-note');
    await new Promise((r) => setTimeout(r, 100));
    s.ws.send(frame('s-note-1'));
    await until(() => s.events.some((e) => e.type === 'audio.error'));
    expect(s.events.find((e) => e.type === 'audio.error')).toMatchObject({
      code: 'video_unsupported',
    });
    expect(s.closes).toEqual([]);
    s.ws.close();
  });

  test('a frame naming another session is refused', async () => {
    const s = await startCall('s-video-2');
    await new Promise((r) => setTimeout(r, 100));
    s.ws.send(frame('someone-elses'));
    await until(() => s.closes.length > 0);
    s.ws.close();
  });

  test('the surface is told when the call passes the warning amount, and the call goes on', async () => {
    const srv = await start({ warnUsd: 0.001 });
    const s = await dial(srv.port, 's-warn-1');
    await until(() => instances.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    // 1000 audio tokens on the default model is $0.003.
    instances[0]!.emit(
      'message',
      JSON.stringify({
        serverContent: { turnComplete: true },
        usageMetadata: {
          promptTokenCount: 1000,
          promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1000 }],
        },
      }),
      false,
    );
    await until(() => s.events.some((e) => e.type === 'audio.cost_warning'));
    expect(s.events.find((e) => e.type === 'audio.cost_warning')).toMatchObject({
      passedUsd: 0.003,
    });
    expect(s.closes).toEqual([]);
    s.ws.close();
  });

  test('a call that reaches the shut-off cost ends, saying so in the whole sentence', async () => {
    const srv = await start({ warnUsd: 100, autoStopUsd: 0.001 });
    const s = await dial(srv.port, 's-stop-1');
    await until(() => instances.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    instances[0]!.emit(
      'message',
      JSON.stringify({
        serverContent: { turnComplete: true },
        usageMetadata: {
          promptTokenCount: 1000,
          promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1000 }],
        },
      }),
      false,
    );
    await until(() => s.closes.length > 0);
    expect(s.events.find((e) => e.type === 'audio.error')).toMatchObject({
      code: 'voice_cost_limit',
      message: 'The call ended at its cost limit of $0.001. Change it in Settings → Voice calls.',
    });
    expect(instances[0]!.closed).toBe(true);
  });
});
