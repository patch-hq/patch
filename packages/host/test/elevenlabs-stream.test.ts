// A reply spoken over one ElevenLabs socket (elevenlabs.ts `openReply`, through
// socket-reply.ts) against a local stand-in for ElevenLabs' streaming-input API
// that answers as ElevenLabs does: base64 PCM in JSON, `isFinal` at the end, then
// it closes the socket itself.

import type { AddressInfo } from 'node:net';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import pino from 'pino';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createElevenLabs, ELEVENLABS_LIVE_MODEL } from '../src/audio/elevenlabs.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import type { TtsChunk } from '../src/audio/tts.js';
import { cascadeSpeechUsd, speechCostUsd, type SpeechUsage } from '../src/audio/voiceCost.js';

const logger = pino({ level: 'silent' });
const KEY = 'el-test-key-0123456789';
const VOICE = 'voice-abc';

function pcmBytes(n: number, value: number): Buffer {
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(value, i * 2);
  return b;
}

interface FakeElevenLabs {
  url: string;
  /** Every JSON message the client sent, in order. */
  received: Array<{ text: string }>;
  requests: IncomingMessage[];
  closed: Promise<void>;
  close(): Promise<void>;
}

/**
 * Speaks each piece of text as 480 samples whose value is the piece's number,
 * split across two messages mid-sample, and answers the empty text with
 * `isFinal` and a close. `refuse` answers the upgrade with an HTTP refusal;
 * `quota` answers the first text with ElevenLabs' quota error and a 1008 close.
 */
async function fakeElevenLabs(
  opts: { refuse?: { status: number; body: string }; quota?: boolean } = {},
): Promise<FakeElevenLabs> {
  const server: Server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  const received: FakeElevenLabs['received'] = [];
  const requests: IncomingMessage[] = [];
  const sockets: WebSocket[] = [];
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  server.on('upgrade', (req, socket, head) => {
    requests.push(req);
    if (opts.refuse) {
      socket.write(
        `HTTP/1.1 ${opts.refuse.status} Refused\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(opts.refuse.body)}\r\n\r\n${opts.refuse.body}`,
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.push(ws);
      let spoken = 0;
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { text: string };
        received.push(msg);
        if (msg.text === ' ') return;
        if (msg.text === '') {
          ws.send(JSON.stringify({ isFinal: true }));
          ws.close(1000);
          return;
        }
        if (opts.quota) {
          ws.send(
            JSON.stringify({
              message: 'This request exceeds your quota of 10000.',
              error: 'quota_exceeded',
              code: 1008,
            }),
          );
          ws.close(1008, 'quota_exceeded');
          return;
        }
        spoken += 1;
        const audio = pcmBytes(480, spoken);
        ws.send(JSON.stringify({ audio: audio.subarray(0, 481).toString('base64') }));
        ws.send(JSON.stringify({ audio: audio.subarray(481).toString('base64'), alignment: {} }));
      });
      ws.on('close', () => resolveClosed());
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}`,
    received,
    requests,
    closed,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.terminate();
        wss.close();
        server.close(() => r());
      }),
  };
}

async function drain(audio: AsyncIterableIterator<TtsChunk>): Promise<TtsChunk[]> {
  const out: TtsChunk[] = [];
  for await (const c of audio) out.push(c);
  return out;
}

let fake: FakeElevenLabs | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe('a reply over one ElevenLabs socket', () => {
  test('one socket per reply: each sentence sent as it is said, the audio streams back in order, billed once', async () => {
    fake = await fakeElevenLabs();
    const usage: SpeechUsage[] = [];
    const tts = createElevenLabs({
      apiKey: KEY,
      logger,
      wsUrl: fake.url,
      onUsage: (u) => usage.push(u),
    });
    const reply = tts.openReply(VOICE);
    const heard = drain(reply.audio);
    reply.say('Hello there.');
    reply.say('How can I help?');
    reply.end();
    const chunks = await heard;
    await fake.closed;

    expect(fake.requests).toHaveLength(1);
    const url = new URL(fake.requests[0]!.url!, 'ws://x');
    expect(url.pathname).toBe(`/v1/text-to-speech/${VOICE}/stream-input`);
    expect(url.searchParams.get('model_id')).toBe('eleven_flash_v2_5');
    expect(url.searchParams.get('output_format')).toBe('pcm_24000');
    expect(url.searchParams.get('auto_mode')).toBe('true');
    expect(fake.requests[0]!.headers['xi-api-key']).toBe(KEY);
    // The opening space, each sentence ending in one space, then the empty text that ends it.
    expect(fake.received).toEqual([
      { text: ' ' },
      { text: 'Hello there. ' },
      { text: 'How can I help? ' },
      { text: '' },
    ]);
    const samples = chunks.flatMap((c) => [...c.pcm]);
    expect(samples).toEqual([...new Array(480).fill(1), ...new Array(480).fill(2)]);
    expect(chunks[0]!.first).toBe(true);
    expect(chunks.slice(1).every((c) => !c.first)).toBe(true);
    expect(reply.model).toBe(ELEVENLABS_LIVE_MODEL);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      provider: 'elevenlabs',
      model: 'eleven_flash_v2_5',
      characters: 27,
    });
    expect(usage[0]!.usd).toBe(speechCostUsd('eleven_flash_v2_5', 27));
  });

  test('the model chosen in Settings speaks the reply, and the call line prices that model', async () => {
    fake = await fakeElevenLabs();
    const tts = createElevenLabs({
      apiKey: KEY,
      logger,
      wsUrl: fake.url,
      getModel: () => 'eleven_multilingual_v2',
    });
    const reply = tts.openReply(VOICE);
    reply.say('Hi.');
    reply.end();
    await drain(reply.audio);
    expect(new URL(fake.requests[0]!.url!, 'ws://x').searchParams.get('model_id')).toBe(
      'eleven_multilingual_v2',
    );
    expect(reply.model).toBe('eleven_multilingual_v2');
    expect(
      cascadeSpeechUsd({
        backend: 'elevenlabs',
        model: 'eleven_multilingual_v2',
        characters: 1000,
        audioSeconds: 0,
      }),
    ).toBe(speechCostUsd('eleven_multilingual_v2', 1000));
    // A model that is not known has no price, never a guessed one.
    expect(cascadeSpeechUsd({ backend: 'elevenlabs', characters: 1000, audioSeconds: 0 })).toBe(
      null,
    );
  });

  test('speaking over the reply drops the socket at once and ends the audio; what was sent is billed', async () => {
    fake = await fakeElevenLabs();
    const usage: SpeechUsage[] = [];
    const tts = createElevenLabs({
      apiKey: KEY,
      logger,
      wsUrl: fake.url,
      onUsage: (u) => usage.push(u),
    });
    const reply = tts.openReply(VOICE);
    const it = reply.audio;
    reply.say('A long answer that the user cuts off.');
    expect((await it.next()).done).toBe(false);
    await reply.cancel();
    await fake.closed;
    expect((await it.next()).done).toBe(true);
    expect(fake.received.some((m) => m.text === '')).toBe(false);
    expect(usage.map((u) => u.characters)).toEqual([37]);
  });

  test('a round with nothing to say sends no text and charges nothing', async () => {
    fake = await fakeElevenLabs();
    const onUsage = vi.fn();
    const tts = createElevenLabs({ apiKey: KEY, logger, wsUrl: fake.url, onUsage });
    const reply = tts.openReply(VOICE);
    reply.end();
    expect(await drain(reply.audio)).toEqual([]);
    expect(fake.received.filter((m) => m.text.trim() !== '')).toEqual([]);
    expect(onUsage).not.toHaveBeenCalled();
  });

  test('a refused key fails the reply in ElevenLabs’ own words', async () => {
    fake = await fakeElevenLabs({
      refuse: {
        status: 401,
        body: JSON.stringify({ detail: { status: 'invalid_api_key', message: 'Invalid API key' } }),
      },
    });
    const tts = createElevenLabs({ apiKey: KEY, logger, wsUrl: fake.url });
    const reply = tts.openReply(VOICE);
    reply.say('Hi.');
    reply.end();
    await expect(drain(reply.audio)).rejects.toThrow(
      'ElevenLabs refused speech: HTTP 401: invalid_api_key Invalid API key',
    );
  });

  test('a spent quota is the shared out-of-credits error', async () => {
    fake = await fakeElevenLabs({ quota: true });
    const tts = createElevenLabs({ apiKey: KEY, logger, wsUrl: fake.url });
    const reply = tts.openReply(VOICE);
    reply.say('Hi.');
    reply.end();
    const err = await drain(reply.audio).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderLimitError);
    expect((err as Error).message).toMatch(/ElevenLabs is out of credits/);
  });

  test('no key or no voice is refused before anything is sent', () => {
    const tts = createElevenLabs({ apiKey: undefined, logger, wsUrl: 'ws://127.0.0.1:1' });
    expect(() => tts.openReply(VOICE)).toThrow(/no ElevenLabs key/);
    const keyed = createElevenLabs({ apiKey: KEY, logger, wsUrl: 'ws://127.0.0.1:1' });
    expect(() => keyed.openReply(undefined)).toThrow(/no voice is chosen/);
  });
});
